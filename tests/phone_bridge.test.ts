import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";

import { bridge_over } from "../src/phone_bridge.ts";
import { start_options } from "../src/phone_daemon_start.ts";

// Node's end of the bridge: what Java writes is pushed in, what Node writes is kept as Java would read it.
class JavaEnd extends Duplex {
  readonly to_java: string[] = [];
  override _read(): void {}
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.to_java.push(...chunk.toString().split("\n").filter(Boolean));
    done();
  }
  from_java(message: unknown): void {
    this.push(`${JSON.stringify(message)}\n`);
  }
}

describe("phone bridge", () => {
  it("sends a call as one line and answers with Java's result", async () => {
    const java = new JavaEnd();
    const bridge = bridge_over(java);
    const answer = bridge.call("device.info", { a: 1 });
    await new Promise((done) => setImmediate(done));
    expect(java.to_java.map((line) => JSON.parse(line))).toEqual([{ id: 1, call: "device.info", args: { a: 1 } }]);
    java.from_java({ id: 1, result: { sdk: 34 } });
    await expect(answer).resolves.toEqual({ sdk: 34 });
  });

  it("keeps Node running only while a call waits for its answer", async () => {
    const java = new JavaEnd();
    const held: boolean[] = [];
    Object.assign(java, { ref: () => held.push(true), unref: () => held.push(false) });
    const bridge = bridge_over(java);
    const answer = bridge.call("wifi.multicast_lock", { held: true });
    expect(held).toEqual([true]);
    java.from_java({ id: 1, result: true });
    await answer;
    expect(held).toEqual([true, false]);
  });

  it("rejects with Java's message, and when the bridge closes", async () => {
    const java = new JavaEnd();
    const bridge = bridge_over(java);
    const refused = bridge.call("nothing");
    java.from_java({ id: 1, error: "no handler named nothing" });
    await expect(refused).rejects.toThrow("no handler named nothing");
    const cut = bridge.call("bridge.echo");
    bridge.close();
    await expect(cut).rejects.toThrow("the bridge to Android closed");
  });

  it("hands events to their listeners, split across chunks", async () => {
    const java = new JavaEnd();
    const bridge = bridge_over(java);
    const heard: unknown[] = [];
    const stop = bridge.on("sms.received", (data) => heard.push(data));
    java.push('{"event":"sms.rec');
    java.push('eived","data":{"from":"+1"}}\n{"event":"other","data":1}\n');
    await new Promise((done) => setImmediate(done));
    stop();
    java.push('{"event":"sms.received","data":2}\n');
    await new Promise((done) => setImmediate(done));
    expect(heard).toEqual([{ from: "+1" }]);
  });

  it("reads the bridge's fd from the start file", () => {
    const read = () => JSON.stringify({ X_APP_DAEMON_TOKEN: "t", X_APP_DATA_DIR: "/d", X_APP_ID: "a", X_APP_BRIDGE_FD: "57" });
    expect(start_options(["node", "main.mjs", "start.json"], {}, read).bridge_fd).toBe(57);
    expect(start_options(["node", "main.mjs"], {}).bridge_fd).toBeUndefined();
  });
});
