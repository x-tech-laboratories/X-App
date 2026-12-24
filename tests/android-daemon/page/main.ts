// The emulator test's page: what render_app does first on a phone running the app's own daemon (prepare_phone_daemon),
// with each step logged as "XAPP_TEST <step> <json>", which Capacitor passes to logcat for run.sh to read.
import { App } from "@capacitor/app";

import { prepare_phone_daemon } from "../../../src/app/web/phone_runtime_screen.tsx";
import { web_api } from "../../../src/app/web/hosts.ts";
import { phone_daemon_plugin } from "../../../src/phone_daemon.ts";
import { test_app } from "../app/src/test_app.ts";

const log = (step: string, value: unknown): void => console.warn(`XAPP_TEST ${step} ${JSON.stringify(value)}`);
const root = document.getElementById("app")!;

async function run(): Promise<void> {
  const state = await phone_daemon_plugin.runtime_state();
  log("runtime", state);
  // The runtime screen, as the user sees it, once it has drawn.
  if (state.state !== "ok") setTimeout(() => log("screen", { heading: root.querySelector("h2")?.textContent ?? null, buttons: [...root.querySelectorAll("button")].map((button) => button.textContent) }), 1000);
  const check = await prepare_phone_daemon({ name: "X-App daemon test", root, foreground: App, wait_ms: 120_000 });
  log("check", check);
  if (!check.answered) return;
  // Straight from the WebView, as the page's own calls will go: without the token it is refused.
  const handshake = await phone_daemon_plugin.get_daemon({ wait_ms: 0 });
  const bare = await fetch(`http://127.0.0.1:${handshake.port}/health`, { cache: "no-store" }).then((reply) => reply.status, (error: unknown) => String(error));
  log("no_token", bare);
  // The page's calls and event stream through web_api, as render_app wires them for a phone: "daemon" app.
  const address = { base_url: `http://127.0.0.1:${handshake.port}`, token: handshake.token };
  const api = web_api(test_app, address);
  // A second window's stream, since the daemon tells every window of a change but the one that made it.
  const other = web_api(test_app, address);
  const heard = new Promise<unknown>((done) => other.on_change((change) => done(change)));
  // The streams say hello before a change can reach them.
  await new Promise((done) => setTimeout(done, 2000));
  const calls = api.calls as unknown as { add_note: (title: string) => Promise<string>; list_notes: () => Promise<{ title: string }[]> };
  await calls.add_note("from the page");
  log("calls", { titles: (await calls.list_notes()).map((note) => note.title) });
  log("event", await Promise.race([heard.then((change) => ({ heard: true, change })), new Promise((done) => setTimeout(() => done({ heard: false, waited_s: 15 }), 15_000))]));
  log("done", { pid: handshake.pid });
}

run().catch((error: unknown) => log("error", error instanceof Error ? error.message : String(error)));
