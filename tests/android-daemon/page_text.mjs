// Prints what the app's WebView shows and what its console logged, as JSON, through its DevTools socket forwarded to
// 127.0.0.1:<port>. The console comes from the messages DevTools keeps from before it attached, errors included.
//
// Usage: node tests/android-daemon/page_text.mjs [--click <a button's text>] <port>

const port = process.argv.at(-1);
const click = process.argv[2] === "--click" ? process.argv[3] : null;
const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = pages.find((each) => each.type === "page" && each.webSocketDebuggerUrl);
if (!target) throw new Error(`no page to inspect among ${JSON.stringify(pages)}`);

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((open, fail) => {
  socket.addEventListener("open", open, { once: true });
  socket.addEventListener("error", () => fail(new Error("the DevTools socket did not open")), { once: true });
});

const console_lines = [];
// The one request waiting for its answer, as they are sent one at a time.
let waiting = null;
const text_of = (args) => args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ");
socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id !== undefined) {
    if (waiting && message.id === waiting.id) waiting.done(message);
  } else if (message.method === "Runtime.consoleAPICalled") console_lines.push(`console.${message.params.type}: ${text_of(message.params.args)}`);
  else if (message.method === "Runtime.exceptionThrown") {
    const details = message.params.exceptionDetails;
    console_lines.push(`Uncaught: ${details.exception?.description ?? details.text}`);
  } else if (message.method === "Log.entryAdded") console_lines.push(`log.${message.params.entry.level}: ${message.params.entry.text}`);
});

let next_id = 0;
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    const id = ++next_id;
    const timer = setTimeout(() => fail(new Error(`${method} got no answer in 10 seconds`)), 10_000);
    waiting = { id, done: (message) => (clearTimeout(timer), (waiting = null), done(message)) };
    socket.send(JSON.stringify({ id, method, params }));
  });

await send("Runtime.enable");
await send("Log.enable");
// The kept messages arrive right after enabling.
await new Promise((done) => setTimeout(done, 1500));

// The button's text travels as an argument, never as part of the code the page runs.
if (click) {
  const page_document = await send("Runtime.evaluate", { expression: "document" });
  const click_function = 'function (text) { [...this.querySelectorAll("button")].find((each) => each.textContent === text)?.click(); }';
  await send("Runtime.callFunctionOn", { objectId: page_document.result.result.objectId, functionDeclaration: click_function, arguments: [{ value: click }] });
}

// The page's address, how much #app holds and its text, read in the page itself.
const expression = `JSON.stringify({
  url: location.href,
  app_children: document.getElementById("app")?.childElementCount ?? null,
  text: (document.body?.textContent ?? "").replace(/\\s+/g, " ").trim().slice(0, 2000),
})`;
const answer = await send("Runtime.evaluate", { expression, returnByValue: true });
socket.close();
const shown = JSON.parse(answer.result?.result?.value ?? JSON.stringify({ error: answer }));
process.stdout.write(`${JSON.stringify({ ...shown, console: console_lines })}\n`);
