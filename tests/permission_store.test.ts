import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_app } from "../src/app/define.ts";
import { adopt_linked_devices, follow_device, followed_devices, follows_to_refresh, forget_holder, introduced_list, list_unlisted_devices, permission_migrations, publish_permissions, read_holder, read_holders, read_permission_list, read_published, receive_followed_list, record_linked_device, set_holder_grant, set_holder_template, unfollow_device, type HolderPermissions } from "../src/permission_store.ts";
import { read_grant, template_grants } from "../src/permissions.ts";
import { sample_app, sample_app_options } from "./app/sample_app.ts";

// The sample app with command scopes of its own, an ordinary one and a sensitive one.
const scoped_app = define_app({ ...sample_app_options, permission_scopes: { commands: { media: {}, power: { sensitive: true } } } });

function open_database(app: typeof sample_app = sample_app): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  app.sync_engine.claim_for_device(database, "laptop");
  return database;
}

function calls(database: DatabaseSync, app: typeof sample_app = sample_app) {
  return app.bind_methods(() => database, () => undefined) as unknown as {
    list_device_permissions: () => { device: string; listed: boolean; template: string | null; grants: { grant: string; until?: string; confirm?: boolean }[] }[];
    set_device_template: (device: string, template: string) => { template: string | null; grants: { grant: string }[] };
    set_device_grant: (device: string, grant: string, until?: string, confirm?: boolean) => { template: string | null; grants: { grant: string; until?: string; confirm?: boolean }[] };
    remove_device_grant: (device: string, grant: string) => { template: string | null; grants: { grant: string }[] };
  };
}

describe("a device's own list", () => {
  it("keeps the list out of sync and only the published row in it", () => {
    const tables = sample_app.features.flatMap((feature) => feature.tables).map((table) => table.name);
    expect(tables).toContain("published_permissions");
    expect(tables).not.toContain("permission_grants");
    expect(tables).not.toContain("permission_holders");
  });

  it("sets a template, then one grant, and removes one, publishing the list under this device's id each time", () => {
    const database = open_database();
    set_holder_template(database, "phone", "standard");
    expect(read_permission_list(database).map((entry) => `${entry.holder} ${entry.domain}${entry.scope ? `.${entry.scope}` : ""}:${entry.level}`)).toEqual(["phone commands:use", "phone data:use", "phone devices:view"]);

    set_holder_grant(database, "phone", { domain: "commands", scope: "media", level: "use" });
    const [published] = read_published(database);
    expect(published).toMatchObject({ device: "laptop", holders: [{ holder: "phone", kind: "device", template: null }] });
    expect(published!.holders[0]!.grants).toHaveLength(4);
  });

  it("forgets a grant whose end time has passed", () => {
    const database = open_database();
    set_holder_grant(database, "phone", { domain: "data", level: "view", until: "2000-01-01T00:00:00.000Z" });
    expect(read_permission_list(database)).toEqual([]);
  });

  it("gives every device linked before lists existed Full access, once, and leaves the ones listed alone", () => {
    const database = open_database();
    set_holder_template(database, "glasses", "view_only");
    adopt_linked_devices(database, ["phone", "glasses"]);
    adopt_linked_devices(database, ["server"]);
    const templates = calls(database).list_device_permissions().map((device) => [device.device, device.template]);
    expect(templates).toEqual([["glasses", "view_only"], ["phone", "full_access"]]);
  });

  it("records the template chosen when a link is accepted, and nothing on a database without the tables", () => {
    const database = open_database();
    record_linked_device(database, "tablet", "execute_only");
    expect(calls(database).list_device_permissions()).toMatchObject([{ device: "tablet", listed: true, template: "execute_only", grants: [{ grant: "data.own:use" }, { grant: "secrets.own:use" }] }]);
    const bare = new DatabaseSync(":memory:");
    expect(() => record_linked_device(bare, "tablet", "execute_only")).not.toThrow();
  });

  it("writes nothing to sync while it lists nobody", () => {
    const database = open_database();
    adopt_linked_devices(database, []);
    expect(read_published(database)).toEqual([]);
  });
});

describe("devices joining and leaving", () => {
  it("gives a device paired directly the default, leaving one listed already alone", () => {
    const database = open_database();
    set_holder_template(database, "glasses", "view_only");
    list_unlisted_devices(database, ["phone", "glasses"]);
    expect(calls(database).list_device_permissions().map((device) => [device.device, device.template])).toEqual([["glasses", "view_only"], ["phone", "standard"]]);
  });

  it("forgets what it allowed a device removed here, and publishes that", () => {
    const database = open_database();
    set_holder_template(database, "phone", "standard");
    forget_holder(database, "phone");
    expect(read_permission_list(database)).toEqual([]);
    expect(read_published(database)).toEqual([expect.objectContaining({ device: "laptop", holders: [] })]);
  });

  it("reads what another device allows this one from that device's published row", () => {
    const desk = open_database();
    sample_app.sync_engine.claim_for_device(desk, "desk");
    set_holder_template(desk, "laptop", "view_only");
    const row = read_published(desk)[0]!;
    const database = open_database();
    database.prepare("INSERT INTO published_permissions (device, holders, updated_at) VALUES (?, ?, ?)").run(row.device, JSON.stringify(row.holders), row.updated_at);
    database.prepare("INSERT INTO published_permissions (device, holders, updated_at) VALUES (?, ?, ?)").run("odd", JSON.stringify([{ holder: "laptop", grants: [{ domain: "files", level: "all" }, "x"] }]), "");
    publish_permissions(database);
    const [desk_entry, odd_entry] = calls(database).list_device_permissions();
    expect(desk_entry).toMatchObject({ device: "desk", listed: false, allows_this_device: { template: "view_only" } });
    expect(odd_entry).toMatchObject({ device: "odd", allows_this_device: { template: null, grants: [] } });
  });

  it("gives the template ids of 0.224.9 their new names, kept here and read from another device's row", () => {
    const database = open_database();
    set_holder_template(database, "phone", "standard");
    set_holder_template(database, "server", "execute_only");
    database.prepare("UPDATE permission_holders SET template = CASE holder WHEN 'phone' THEN 'portable' ELSE 'managed' END").run();
    database.exec(permission_migrations[1] as string);
    expect(calls(database).list_device_permissions().map((device) => [device.device, device.template])).toEqual([["phone", "standard"], ["server", "execute_only"]]);
    database.prepare("INSERT INTO published_permissions (device, holders, updated_at) VALUES (?, ?, ?)").run("desk", JSON.stringify([{ holder: "laptop", kind: "device", template: "trusted", grants: [] }]), "");
    expect(read_published(database).find((row) => row.device === "desk")?.holders[0]?.template).toBe("full_access");
    expect(() => calls(database).set_device_template("phone", "trusted")).toThrow();
  });
});

describe("the permission calls", () => {
  it("are described for the API and MCP", () => {
    for (const name of ["list_device_permissions", "set_device_template", "set_device_grant", "remove_device_grant"]) {
      expect(sample_app.method_names).toContain(name);
      expect((sample_app.api_spec as Record<string, { description: string }>)[name]?.description).toBeTruthy();
    }
    expect(sample_app.is_read_only("list_device_permissions")).toBe(true);
    expect(sample_app.is_read_only("set_device_grant")).toBe(false);
    // Only the user at the page changes the list until tokens take grants; reading it stays open.
    for (const name of ["set_device_template", "set_device_grant", "remove_device_grant", "unlist_device", "follow_device", "unfollow_device"]) expect(sample_app.page_only.is_page_only(name)).toBe(true);
    expect(sample_app.page_only.is_page_only("list_device_permissions")).toBe(false);
  });

  it("lists the devices sync knows with what this device allows each, a device not listed getting nothing", () => {
    const database = open_database();
    sample_app.sync_engine.write_peer(database, "phone", {});
    calls(database).set_device_template("server", "execute_only");
    expect(calls(database).list_device_permissions()).toMatchObject([
      { device: "phone", listed: false, template: null, grants: [] },
      { device: "server", listed: true, template: "execute_only" },
    ]);
  });

  it("sets a template and grants, and removes a grant by its domain and scope", () => {
    const database = open_database(scoped_app);
    const methods = calls(database, scoped_app);
    expect(methods.set_device_template("phone", "standard").template).toBe("standard");

    const set = methods.set_device_grant("phone", "commands.power:use", "2030-01-01T10:00:00+02:00", true);
    expect(set.template).toBeNull();
    expect(set.grants).toContainEqual(expect.objectContaining({ grant: "commands.power:use", until: "2030-01-01T08:00:00.000Z", confirm: true }));

    expect(methods.remove_device_grant("phone", "commands.power").template).toBe("standard");
    expect(methods.remove_device_grant("phone", "devices:view").grants.map((grant) => grant.grant)).toEqual(["commands:use", "data:use"]);
  });

  it("takes a device off the list with every grant, so it is allowed nothing", () => {
    const methods = calls(open_database()) as ReturnType<typeof calls> & { unlist_device: (device: string) => { listed: boolean; template: string | null; grants: unknown[] } };
    methods.set_device_template("phone", "standard");
    expect(methods.unlist_device("phone")).toMatchObject({ listed: false, template: null, grants: [] });
  });

  it("refuses what is not a grant, a scope no one declared, a template it does not know, and this device itself", () => {
    const database = open_database();
    const methods = calls(database);
    expect(() => methods.set_device_grant("phone", "data:everything")).toThrow("is not a grant");
    expect(() => methods.set_device_grant("phone", "commands.media:use")).toThrow("The commands domain has no scope media");
    expect(() => methods.set_device_grant("phone", "data:view", "tomorrow")).toThrow("until must be a time");
    expect(() => methods.set_device_template("phone", "owner")).toThrow("is not a template");
    expect(() => methods.set_device_template("laptop", "full_access")).toThrow("name another device");
    expect(() => methods.set_device_template("", "full_access")).toThrow("Name the device");
    expect(() => methods.remove_device_grant("phone", "files")).toThrow("does not name a grant");
    expect(methods.set_device_grant("phone", "data.settings:view").grants).toEqual([expect.objectContaining({ grant: "data.settings:view" })]);
  });
});

describe("permission_scopes", () => {
  it("joins the app's scopes to X-App's own", () => {
    const app = define_app({ ...sample_app_options, permission_scopes: { commands: { media: {}, power: { sensitive: true, label: "Suspend and shut down", wait: "10m" } } } });
    expect(app.permission_scopes).toEqual({
      data: { own: { label: "Its own rows" }, settings: { sensitive: true, label: "Settings" } },
      secrets: { own: { label: "Its own secrets" }, settings: { sensitive: true, label: "The app's keys and passwords in Settings" } },
      commands: { ping: { label: "Check that it answers", wait: "15s" }, media: {}, power: { sensitive: true, label: "Suspend and shut down", wait: "10m" } },
    });
    expect(sample_app.permission_scopes.data).toEqual({ own: { label: "Its own rows" }, settings: { sensitive: true, label: "Settings" } });
  });

  it("lets a grant name a scope the app declared", () => {
    const methods = calls(open_database(scoped_app), scoped_app);
    expect(methods.set_device_grant("phone", "commands.media:use").grants).toEqual([expect.objectContaining({ grant: "commands.media:use" })]);
  });

  it("refuses at start what a grant could not name or a request could not wait by", () => {
    const with_scopes = (permission_scopes: unknown) => () => define_app({ ...sample_app_options, permission_scopes: permission_scopes as never });
    expect(with_scopes({ files: { photos: {} } })).toThrow("names the domain files");
    expect(with_scopes({ data: { Photos: {} } })).toThrow("needs an id of lower case letters");
    expect(with_scopes({ data: { own: {} } })).toThrow("is X-App's own");
    expect(with_scopes({ data: { photos: { secret: true } } })).toThrow("has secret");
    expect(with_scopes({ data: { photos: { sensitive: "yes" } } })).toThrow("needs sensitive as true or false");
    expect(with_scopes({ data: { photos: { label: " " } } })).toThrow("needs a label in words");
    expect(with_scopes({ data: { photos: { wait: "2m" } } })).toThrow("only a command scope has");
    expect(with_scopes({ commands: { power: { wait: "soon" } } })).toThrow("must be a duration");
    expect(with_scopes({ commands: { power: { wait: "0s" } } })).toThrow("longer than nothing");
  });
});

// A list as a followed device sends it, each holder with a template's grants and any more named.
function list_of(...holders: [string, string, ...string[]][]): HolderPermissions[] {
  return holders.map(([holder, template, ...more]) => ({ holder, kind: "device", template: null, grants: [...template_grants(template as "standard"), ...more.map(read_grant)] }));
}

const summary = (database: DatabaseSync) => read_holders(database).map((holder) => [holder.holder, holder.template ?? holder.grants.map((grant) => `${grant.domain}${grant.scope ? `.${grant.scope}` : ""}:${grant.level}`).join(" "), (holder.introduced_by ?? []).join(",")]);

describe("following", () => {
  it("leaves what the device followed may do as it is, publishes that it follows it, and introduces only once its list came from it", () => {
    const database = open_database();
    set_holder_template(database, "desk", "standard");
    follow_device(database, "desk");
    expect(followed_devices(database)).toEqual(["desk"]);
    expect(read_holder(database, "desk")?.template).toBe("standard");
    // What it may do here is this device's own to change, followed or not.
    expect(calls(database).set_device_template("desk", "view_only").template).toBe("view_only");
    expect(read_published(database)[0]).toMatchObject({ device: "laptop", follows: ["desk"] });
    expect(follows_to_refresh(database)).toEqual(["desk"]);
    expect(receive_followed_list(database, "stranger", list_of(["phone", "full_access"]), "")).toBe(false);
    expect(receive_followed_list(database, "desk", list_of(["phone", "full_access"], ["laptop", "view_only"], ["desk", "view_only"]), "")).toBe(true);
    // Itself and the device followed are left out; the phone comes at the default, not at what the device followed gives it.
    expect(summary(database)).toEqual([["desk", "view_only", ""], ["phone", "standard", "desk"]]);
    expect(follows_to_refresh(database)).toEqual([]);
  });

  it("keeps a change made here to an introduced device, and a change on the device followed changes nothing here", () => {
    const database = open_database();
    follow_device(database, "desk");
    receive_followed_list(database, "desk", list_of(["phone", "standard"]), "1");
    expect(calls(database).set_device_template("phone", "full_access").template).toBe("full_access");
    receive_followed_list(database, "desk", list_of(["phone", "view_only"]), "2");
    expect(summary(database)).toEqual([["phone", "full_access", "desk"]]);
  });

  it("removes an introduced device the device followed drops, but not one linked here, and not one another followed device lists", () => {
    const database = open_database();
    set_holder_template(database, "tv", "view_only");
    follow_device(database, "desk");
    follow_device(database, "nas");
    receive_followed_list(database, "desk", list_of(["phone", "standard"], ["tablet", "standard"], ["tv", "full_access"], ["server", "execute_only"]), "");
    receive_followed_list(database, "nas", list_of(["tablet", "view_only"]), "");
    expect(summary(database)).toEqual([["phone", "standard", "desk"], ["server", "standard", "desk"], ["tablet", "standard", "desk,nas"], ["tv", "view_only", ""]]);
    receive_followed_list(database, "desk", [{ holder: "server", kind: "device", template: null, grants: [read_grant("data:none")] }], "");
    // A device listed with nothing counts as unlisted; one the other followed device lists stays, now introduced by it alone.
    expect(summary(database)).toEqual([["tablet", "standard", "nas"], ["tv", "view_only", ""]]);
  });

  it("keeps a device removed here at No access while the device followed still lists it, and drops it once it does not", () => {
    const database = open_database();
    follow_device(database, "desk");
    receive_followed_list(database, "desk", list_of(["phone", "standard"]), "");
    forget_holder(database, "phone");
    receive_followed_list(database, "desk", list_of(["phone", "full_access"]), "");
    receive_followed_list(database, "desk", list_of(["phone", "standard"]), "");
    expect(summary(database)).toEqual([["phone", "", "desk"]]);
    expect(read_permission_list(database)).toEqual([]);
    expect(calls(database).list_device_permissions()).toMatchObject([{ device: "phone", listed: false, template: null }]);
    receive_followed_list(database, "desk", [], "");
    expect(summary(database)).toEqual([]);
  });

  it("on stopping, keeps the entries as this device's own; on removing the device followed, drops the ones only it introduced", () => {
    const database = open_database();
    set_holder_template(database, "desk", "full_access");
    follow_device(database, "desk");
    receive_followed_list(database, "desk", list_of(["phone", "standard"]), "");
    unfollow_device(database, "desk");
    expect(summary(database)).toEqual([["desk", "full_access", ""], ["phone", "standard", ""]]);
    expect(read_published(database)[0]?.follows).toEqual([]);

    follow_device(database, "desk");
    follow_device(database, "nas");
    receive_followed_list(database, "desk", list_of(["phone", "standard"], ["tablet", "view_only"]), "");
    receive_followed_list(database, "nas", list_of(["tablet", "standard"]), "");
    forget_holder(database, "desk");
    expect(followed_devices(database)).toEqual(["nas"]);
    expect(summary(database)).toEqual([["phone", "standard", ""], ["tablet", "standard", "nas"]]);
  });

  it("never removes a device this one follows, though another followed device introduced it and drops it", () => {
    const database = open_database();
    follow_device(database, "desk");
    receive_followed_list(database, "desk", list_of(["nas", "standard"]), "");
    follow_device(database, "nas");
    receive_followed_list(database, "desk", [], "");
    expect(summary(database)).toEqual([["nas", "standard", ""]]);
  });

  it("on upgrading, keeps the entries the follow set and the device followed at Full access, each now this device's own to change", () => {
    const database = open_database();
    // As 0.225.0 left them: the device followed at Full access, and an entry mirrored from it at its level there.
    set_holder_template(database, "desk", "full_access");
    set_holder_template(database, "phone", "view_only");
    database.prepare("UPDATE permission_holders SET set_by = ? WHERE holder = 'phone'").run(JSON.stringify(["desk"]));
    database.prepare("INSERT INTO permission_follows (device, holders, seen) VALUES ('desk', ?, '')").run(JSON.stringify(list_of(["phone", "view_only"])));
    receive_followed_list(database, "desk", list_of(["phone", "full_access"]), "1");
    expect(summary(database)).toEqual([["desk", "full_access", ""], ["phone", "view_only", "desk"]]);
    expect(calls(database).set_device_template("desk", "standard").template).toBe("standard");
    expect(calls(database).set_device_template("phone", "standard").template).toBe("standard");
  });

  it("tells a follower only which devices it lists, with what each may do only when asked to show them", () => {
    const database = open_database();
    set_holder_template(database, "phone", "standard");
    set_holder_template(database, "token-1", "view_only", "token");
    set_holder_grant(database, "tv", { domain: "data", level: "none" });
    expect(introduced_list(database, false)).toEqual([{ holder: "phone", kind: "device", template: null, grants: [] }]);
    expect(introduced_list(database, true)).toMatchObject([{ holder: "phone", template: "standard" }]);
  });

  it("refuses to follow a device whose list says it follows this one", () => {
    const database = open_database();
    database.prepare("INSERT INTO published_permissions (device, holders, follows, updated_at) VALUES (?, ?, ?, ?)").run("desk", "[]", JSON.stringify(["laptop"]), "");
    expect(() => follow_device(database, "desk")).toThrow("two devices may not follow each other");
    expect(followed_devices(database)).toEqual([]);
  });

  it("asks again for the list of a followed device whose published row changed", () => {
    const database = open_database();
    follow_device(database, "desk");
    database.prepare("INSERT INTO published_permissions (device, holders, follows, updated_at) VALUES (?, ?, ?, ?)").run("desk", "[]", "[]", "t1");
    receive_followed_list(database, "desk", [], "t1");
    expect(follows_to_refresh(database)).toEqual([]);
    database.prepare("UPDATE published_permissions SET updated_at = 't2' WHERE device = 'desk'").run();
    expect(follows_to_refresh(database)).toEqual(["desk"]);
  });
});
