// A synced table whose rows only the device each is about may write, whoever else sends them and whatever it holds.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine, mark_peer_for_resend, type ApplyCheck } from "../src/sync_engine.ts";

const engine = create_sync_engine({
  tables: [
    { name: "statuses", key_columns: ["id"], device_column: "device", device_writes_only: true, secret_columns: { sealed: "deploy" } },
    { name: "notes", key_columns: ["id"], device_column: "device" },
  ],
});
// The same tables without the option, to collect what a device that does not keep to it would send.
const careless = create_sync_engine({ tables: [{ name: "statuses", key_columns: ["id"], device_column: "device", secret_columns: { sealed: "deploy" } }, { name: "notes", key_columns: ["id"], device_column: "device" }] });

// Devices by the ids their peers know them by.
const a = "device-a";
const b = "device-b";
const c = "device-c";

function open_device(device = "device-here"): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  migrate(database, [
    `CREATE TABLE statuses (id TEXT PRIMARY KEY, device TEXT, battery INTEGER, sealed TEXT);
     CREATE TABLE notes (id TEXT PRIMARY KEY, device TEXT, text TEXT)`,
  ]);
  engine.install(database);
  engine.claim_for_device(database, device);
  return database;
}

// Sends what the receiver has not had from this copy, as from the device given, under a check if one is given.
function send(from: SqlDatabase, to: SqlDatabase, sender: string, check?: ApplyCheck | null): number {
  const receiver = engine.read_state(to).site;
  const known = engine.read_peer(from, receiver);
  const outgoing = engine.collect_changes_since(from, known.sent_seq, receiver);
  engine.write_peer(from, receiver, { site: receiver, sent_seq: outgoing.up_to_seq });
  return engine.apply_changes(to, outgoing.changes, check, null, sender);
}

// Sends everything this copy holds as a device that passes on rows it should not, so the receiver's own rule is what stops them.
function force(from: SqlDatabase, to: SqlDatabase, sender: string, check?: ApplyCheck | null): number {
  return engine.apply_changes(to, careless.collect_changes_since(from, 0, engine.read_state(to).site).changes, check, null, sender);
}

const statuses = (database: SqlDatabase) => database.prepare("SELECT id, device, battery FROM statuses ORDER BY id").all().map((row) => ({ ...(row as object) }));
const refused = (database: SqlDatabase) => engine.read_refusals(database).latest.map((each) => [each.sender, each.table, each.key]);
// A check that lets the sender write everything, as Data at Use in every scope does.
const allows_all = (sender: string): ApplyCheck => ({ sender, may_write: () => true });

describe("a table written only by the device each row is about", () => {
  it("takes a device's own row from it and refuses a row about it from any other device, Full access included", () => {
    const here = open_device();
    const device_a = open_device(a);
    const device_b = open_device(b);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 80)`);
    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-forged', '${a}', 1), ('s-b', '${b}', 50)`);

    send(device_a, here, a);
    force(device_b, here, b);
    expect(statuses(here)).toEqual([{ id: "s-a", device: a, battery: 80 }, { id: "s-b", device: b, battery: 50 }]);
    expect(refused(here)).toEqual([[b, "statuses", "s-forged"]]);

    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 5)`);
    force(device_b, here, b, allows_all(b));
    expect(statuses(here)).toContainEqual({ id: "s-a", device: a, battery: 80 });
    expect(refused(here)[0]).toEqual([b, "statuses", "s-a"]);
  });

  it("leaves a table without the option to the sender's grants", () => {
    const here = open_device();
    const device_b = open_device(b);
    device_b.exec(`INSERT INTO notes VALUES ('n1', '${a}', 'about a')`);
    force(device_b, here, b);
    expect(here.prepare("SELECT id FROM notes").all().map((row) => ({ ...(row as object) }))).toEqual([{ id: "n1" }]);
    expect(engine.read_refusals(here).count).toBe(0);
  });

  it("refuses a device's row a third device passes on anyway, and takes it from the device itself", () => {
    const device_a = open_device(a);
    const device_b = open_device(b);
    const device_c = open_device(c);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 70)`);

    send(device_a, device_b, a);
    expect(statuses(device_b)).toEqual([{ id: "s-a", device: a, battery: 70 }]);
    force(device_b, device_c, b);
    expect(statuses(device_c)).toEqual([]);
    expect(refused(device_c)).toEqual([[b, "statuses", "s-a"]]);

    send(device_a, device_c, a);
    expect(statuses(device_c)).toEqual([{ id: "s-a", device: a, battery: 70 }]);
  });

  it("refuses a deletion from another device, a deletion of a row not held, and takes one from the row's device", () => {
    const here = open_device();
    const device_a = open_device(a);
    const device_b = open_device(b);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 60)`);
    send(device_a, here, a);
    send(device_a, device_b, a);

    device_b.exec("DELETE FROM statuses WHERE id = 's-a'");
    force(device_b, here, b, allows_all(b));
    expect(statuses(here)).toEqual([{ id: "s-a", device: a, battery: 60 }]);
    expect(refused(here)).toEqual([[b, "statuses", "s-a"]]);

    const fresh = open_device();
    force(device_b, fresh, b);
    expect(refused(fresh)).toEqual([[b, "statuses", "s-a"]]);

    device_a.exec("DELETE FROM statuses WHERE id = 's-a'");
    send(device_a, here, a);
    expect(statuses(here)).toEqual([]);
  });

  it("refuses a write that moves a row to another device, from either device", () => {
    const here = open_device();
    const device_a = open_device(a);
    const device_b = open_device(b);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 40)`);
    send(device_a, here, a);
    send(device_a, device_b, a);

    // Once the row names another device its own device no longer sends it; one that does anyway is refused.
    device_a.exec(`UPDATE statuses SET device = '${b}' WHERE id = 's-a'`);
    expect(send(device_a, here, a)).toBe(0);
    force(device_a, here, a);
    expect(statuses(here)).toEqual([{ id: "s-a", device: a, battery: 40 }]);

    device_b.exec(`UPDATE statuses SET device = '${b}', battery = 1 WHERE id = 's-a'`);
    force(device_b, here, b);
    expect(statuses(here)).toEqual([{ id: "s-a", device: a, battery: 40 }]);
    expect(refused(here)).toEqual([[b, "statuses", "s-a"], [a, "statuses", "s-a"]]);
  });

  it("removes a withdrawn row only when its own device withdraws it", () => {
    const here = open_device();
    const device_a = open_device(a);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 30)`);
    send(device_a, here, a);

    const from_b = engine.apply_withdrawals(here, [{ table: "statuses", key: "s-a" }], { sender: b, sent_up_to: Number.MAX_SAFE_INTEGER, check: null });
    expect(from_b).toEqual({ removed: 0, refused: 1, kept: [] });
    expect(statuses(here)).toHaveLength(1);
    expect(refused(here)).toEqual([[b, "statuses", "s-a"]]);

    const from_a = engine.apply_withdrawals(here, [{ table: "statuses", key: "s-a" }], { sender: a, sent_up_to: Number.MAX_SAFE_INTEGER, check: null });
    expect(from_a).toEqual({ removed: 1, refused: 0, kept: [] });
    expect(statuses(here)).toEqual([]);
  });

  it("sets a sealed secret of a row only from the row's device", () => {
    const here = open_device();
    const device_a = open_device(a);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 20)`);
    send(device_a, here, a);
    const secret = (sender: string, value: string) => engine.apply_secrets(here, [{ table: "statuses", key: "s-a", column: "sealed", value, ts: Date.now() + 1000, site: sender }], () => true, sender);

    expect(secret(b, "from b")).toBe(0);
    expect(refused(here)).toEqual([[b, "statuses", "s-a"]]);
    expect(secret(a, "from a")).toBe(1);
    expect(here.prepare("SELECT sealed FROM statuses").get()).toEqual({ sealed: "from a" });
  });

  it("checks nothing when no sender is known, as for a copy applied here", () => {
    const here = open_device();
    const device_b = open_device(b);
    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 10)`);
    const outgoing = careless.collect_changes_since(device_b, 0, engine.read_state(here).site);
    engine.apply_changes(here, outgoing.changes);
    expect(statuses(here)).toHaveLength(1);
  });

  it("does not pass on a row about another device, so the third device records no refusal, and still sends its own", () => {
    const device_a = open_device(a);
    const device_b = open_device(b);
    const device_c = open_device(c);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 70)`);
    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-b', '${b}', 50), ('s-forged', '${a}', 1)`);

    send(device_a, device_b, a);
    send(device_b, device_c, b);
    expect(statuses(device_c)).toEqual([{ id: "s-b", device: b, battery: 50 }]);
    expect(engine.read_refusals(device_c).count).toBe(0);

    send(device_a, device_c, a);
    expect(statuses(device_c)).toEqual([{ id: "s-a", device: a, battery: 70 }, { id: "s-b", device: b, battery: 50 }]);
  });

  it("sends a removal made here and does not pass on one its device made", () => {
    const device_a = open_device(a);
    const device_b = open_device(b);
    const device_c = open_device(c);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 70)`);
    send(device_a, device_b, a);
    send(device_a, device_c, a);

    device_a.exec("DELETE FROM statuses WHERE id = 's-a'");
    send(device_a, device_b, a);
    expect(statuses(device_b)).toEqual([]);
    expect(engine.collect_changes_since(device_b, 0, engine.read_state(device_c).site).changes).toEqual([]);
    send(device_a, device_c, a);
    expect(statuses(device_c)).toEqual([]);
    expect(engine.read_refusals(device_c).count).toBe(0);
  });

  it("never withdraws a row it does not send", () => {
    const device_a = open_device(a);
    const device_b = open_device(b);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 70)`);
    send(device_a, device_b, a);
    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-b', '${b}', 50)`);

    // The peer was sent everything once and now may see nothing, so each row it was sent is withdrawn.
    engine.note_sent(device_b, c, [], null);
    mark_peer_for_resend(device_b, c);
    engine.plan_withdrawals(device_b, c, () => false);
    expect(engine.pending_withdrawals(device_b, c, () => false).map((row) => row.key)).toEqual(["s-b"]);
  });

  it("claims after a restore only its own rows, removing none from the peer and leaving the others' versions alone", () => {
    const device_a = open_device(a);
    const device_b = open_device(b);
    const device_c = open_device(c);
    device_a.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-a', '${a}', 70)`);
    send(device_a, device_b, a);
    device_b.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-b', '${b}', 50)`);
    device_c.exec(`INSERT INTO statuses (id, device, battery) VALUES ('s-c', '${c}', 30)`);
    const site_a = engine.read_state(device_a).site;

    engine.claim_everything(device_b, careless.collect_snapshot(device_c).changes);
    const sent = engine.collect_changes_since(device_b, 0, engine.read_state(device_c).site).changes;
    expect([...new Set(sent.map((change) => change.key))]).toEqual(["s-b"]);
    expect(device_b.prepare("SELECT DISTINCT site FROM sync_cells WHERE row_key = 's-a'").all().map((row) => ({ ...(row as object) }))).toEqual([{ site: site_a }]);
  });

  it("refuses at start a table written only by its device that names no device column", () => {
    expect(() => create_sync_engine({ tables: [{ name: "statuses", key_columns: ["id"], device_writes_only: true }] })).toThrow("names no device_column");
  });
});
