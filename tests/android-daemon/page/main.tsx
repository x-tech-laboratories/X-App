// The emulator test's page: what render_app does first on a phone running the app's own daemon
// (start_phone_daemon_answered), with each step logged as "XAPP_TEST <step> <json>", which Capacitor passes to logcat
// for run.sh to read, then the app itself, drawn by render_app, whose text run.sh reads through DevTools.
import { App } from "@capacitor/app";
import { useEffect, useState } from "react";

import { render_app } from "../../../src/app/web/app_page.tsx";
import { use_data } from "../../../src/app/web/page.ts";
import { on_permissions, open_app_settings, read_permissions, request_permissions } from "../../../src/app/web/phone_permissions.ts";
import { start_phone_daemon_answered } from "../../../src/app/web/phone_runtime_screen.tsx";
import { web_api } from "../../../src/app/web/hosts.ts";
import { phone_daemon_plugin } from "../../../src/phone_daemon.ts";
import { indexed_db_files, open_wasm_database } from "../../../src/web/sqlite_wasm.ts";
import { test_app } from "../app/src/test_app.ts";

const log = (step: string, value: unknown): void => console.warn(`XAPP_TEST ${step} ${JSON.stringify(value)}`);
const root = document.getElementById("app")!;

const contacts = "android.permission.READ_CONTACTS";

// How the one permission the test asks for stands, and asking for it.
function ContactsPermission() {
  const [state, set_state] = useState("unread");
  const show = (states: Record<string, string>): void => set_state(states[contacts] ?? "missing");
  const failed = (error: unknown): void => set_state(`failed: ${String(error)}`);
  useEffect(() => {
    read_permissions([contacts]).then(show, failed);
    return on_permissions(show);
  }, []);
  // One the app does not declare is refused.
  const ask_undeclared = (): void => void request_permissions(["android.permission.READ_SMS"]).then(() => set_state("asked for one not declared"), (error: unknown) => set_state(`refused: ${String(error)}`));
  return (
    <>
      <p>{`Contacts: ${state}.`}</p>
      <button type="button" onClick={() => void request_permissions([contacts]).then(show, failed)}>Ask for contacts</button>
      <button type="button" onClick={ask_undeclared}>Ask for messages</button>
      <button type="button" onClick={() => void open_app_settings().catch(failed)}>Open settings</button>
    </>
  );
}

// Set by the button below, so the next start hands the page's data over before anything else reaches the daemon.
const hands_over = "hands-over";

// Leaves a note in the page's own storage, as an app that kept its phone data there did.
async function keep_in_page(): Promise<void> {
  const database = await open_wasm_database({ files: indexed_db_files(test_app.id), file_name: test_app.database_file });
  test_app.open_store(database.connection);
  (test_app.bind_methods(() => database.connection, () => undefined) as unknown as { add_note: (title: string) => void }).add_note("kept in the page");
  await database.save_now();
  localStorage.setItem(hands_over, "yes");
}

function OldPageData() {
  const [said, set_said] = useState("");
  return <><button type="button" onClick={() => void keep_in_page().then(() => set_said("Kept a note in the page."), (error: unknown) => set_said(String(error)))}>Keep in the page</button><p>{said}</p></>;
}

// The app's one page: its notes, read from the daemon, and the permission.
function NotesPage() {
  const notes = use_data((api) => (api as unknown as { list_notes: () => Promise<{ title: string }[]> }).list_notes());
  return <><ul>{notes.data?.map((note, at) => <li key={at}>{`Note: ${note.title}`}</li>)}</ul><ContactsPermission /><OldPageData /></>;
}

const draw = (): Promise<void> => render_app({ app: test_app, pages: [{ id: "notes", label: "Notes", view: () => <NotesPage /> }] }, root);

async function run(): Promise<void> {
  const state = await phone_daemon_plugin.runtime_state();
  log("runtime", state);
  // The runtime screen, as the user sees it, once it has drawn.
  if (state.state !== "ok") setTimeout(() => log("screen", { heading: root.querySelector("h2")?.textContent ?? null, buttons: [...root.querySelectorAll("button")].map((button) => button.textContent) }), 1000);
  const check = await start_phone_daemon_answered({ name: "X-App daemon test", root, foreground: App, wait_ms: 120_000 });
  log("check", check);
  if (!check.answered) return;
  if (localStorage.getItem(hands_over)) return draw();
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
  await draw();
}

run().catch((error: unknown) => log("error", error instanceof Error ? error.message : String(error)));
