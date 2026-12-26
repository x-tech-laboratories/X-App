// The emulator test app's own daemon: a small app with one table of notes, run with X-App's run_daemon, which on the
// phone starts it behind the token front (app/phone_daemon_run). x-app-android bundles this file into the app; like the page, it takes X-App from this checkout.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { run_daemon } from "../../../../../src/app/daemon.ts";
import { phone_bridge } from "../../../../../src/phone_bridge.ts";
import { start_options } from "../../../../../src/phone_daemon_start.ts";

import { test_app } from "../test_app.ts";

await run_daemon(test_app);

// The bridge to Android, checked once the daemon runs; run.sh reads the result from the data folder.
const bridge = phone_bridge();
if (bridge) {
  const settle = <T>(promise: Promise<T>): Promise<T | { error: string }> => promise.catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  const heard = new Promise((done) => bridge.on("test.ping", done));
  const result = {
    echo: await settle(bridge.call("bridge.echo", { word: "hi" })),
    device: await settle(bridge.call("device.info")),
    greet: await settle(bridge.call("test.greet", { name: "daemon" })),
    multicast: await settle(bridge.call("wifi.multicast_lock", { held: true })),
    handlers: await settle(bridge.call("bridge.handlers")),
    missing: await settle(bridge.call("no.such.handler")),
    notice: await settle(bridge.call("notice.show", { key: "bridge-check", title: "Bridge check", body: "A notice from the daemon", url: "", urgency: "normal" })),
    event: (await settle(bridge.call("bridge.emit", { event: "test.ping", data: { n: 1 } })), await Promise.race([heard, new Promise((done) => setTimeout(() => done("not heard in 5 s"), 5000))])),
  };
  writeFileSync(join(start_options(process.argv, process.env).data_dir, "bridge-check.json"), JSON.stringify(result));
}
