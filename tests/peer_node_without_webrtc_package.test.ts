// A daemon's sync node on a processor node-datachannel has a build for, where the package holding that build is not
// installed. It is a file of its own because Node keeps the outcome of loading a module until the process ends.

import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { start_daemon_node } from "../src/peer_node.ts";

it("starts on TCP alone where the native addon's package is missing, and says so in one line", async () => {
  const hooks = registerHooks({ resolve: (specifier, context, next) => next(specifier.startsWith("@node-datachannel/") ? "not-installed" : specifier, context) });
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

  const node = await start_daemon_node({
    app: "x-test", key_file: join(mkdtempSync(join(tmpdir(), "without-webrtc-")), "key"), port: 0, host: "127.0.0.1", local_discovery: false, open_router_port: false,
    answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) },
  });
  hooks.deregister();
  const addresses = node.addresses();
  await node.stop();

  expect(addresses).toEqual([expect.stringMatching(/^\/ip4\/127\.0\.0\.1\/tcp\/\d+\/p2p\/\w+$/)]);
  expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringMatching(/^x-test sync node runs without WebRTC-Direct, .*Cannot find module 'not-installed'$/)]);
});
