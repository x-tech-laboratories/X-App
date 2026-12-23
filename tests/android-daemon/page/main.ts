// The emulator test's page: what render_app does first on a phone running the app's own daemon (prepare_phone_daemon),
// with each step logged as "XAPP_TEST <step> <json>", which Capacitor passes to logcat for run.sh to read.
import { App } from "@capacitor/app";

import { prepare_phone_daemon } from "../../../src/app/web/phone_runtime_screen.tsx";
import { phone_daemon_plugin } from "../../../src/phone_daemon.ts";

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
  log("done", { pid: handshake.pid });
}

run().catch((error: unknown) => log("error", error instanceof Error ? error.message : String(error)));
