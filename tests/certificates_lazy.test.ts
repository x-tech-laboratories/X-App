// Node's default authorities are only set up before the first TLS connection, since reading the system's takes about
// half a second on a phone. A file of its own: the waiting is per process, and the other certificate tests connect.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { describe, expect, it, vi } from "vitest";

import { create_certificate_trust } from "../src/certificates.ts";

describe("create_certificate_trust with use_in_node", () => {
  it("leaves Node's authorities alone until the first connection, then sets them and puts tls.connect back", async () => {
    const connect = tls.connect;
    const read_authorities = vi.spyOn(tls, "getCACertificates");
    const set_authorities = vi.spyOn(tls, "setDefaultCACertificates");
    create_certificate_trust({ file: join(mkdtempSync(join(tmpdir(), "x-app-ca-")), "trusted-certificates.json"), use_in_node: true });
    expect(read_authorities).not.toHaveBeenCalled();
    expect(set_authorities).not.toHaveBeenCalled();

    const socket = tls.connect({ host: "127.0.0.1", port: 1 });
    await new Promise((resolve) => socket.once("error", resolve));

    expect(read_authorities).toHaveBeenCalledWith("system");
    expect(set_authorities).toHaveBeenCalledTimes(1);
    expect(tls.connect).toBe(connect);
  });
});
