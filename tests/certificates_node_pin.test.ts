// A certificate the user trusted is pinned to its own host on every way Node connects (tls.connect, https and fetch),
// even when it could sign others. Certificates are made with openssl in a test's own folder, as in certificates.test.ts.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request as https_request, createServer, type Server } from "node:https";
import { isIP, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create_certificate_trust, type CertificateTrust } from "../src/certificates.ts";

const folder = mkdtempSync(join(tmpdir(), "x-libs-node-pin-"));

function openssl(...args: string[]): void {
  execFileSync("openssl", args, { cwd: folder, stdio: "ignore" });
}

interface Credentials {
  key: string;
  cert: string;
}

function read(name: string): Credentials {
  return { key: readFileSync(join(folder, `${name}.key`), "utf8"), cert: readFileSync(join(folder, `${name}.pem`), "utf8") };
}

// A self-signed certificate for localhost and 127.0.0.1 that may also sign others, as openssl req -x509 makes by default.
function signing_self_signed(name: string): Credentials {
  openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.pem`, "-days", "30", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE");
  return read(name);
}

// A self-signed certificate that signs no others, for the names given, such as "IP:::1".
function self_signed_for(name: string, names: string): Credentials {
  openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.pem`, "-days", "30", "-subj", `/CN=${name}`, "-addext", `subjectAltName=${names}`, "-addext", "basicConstraints=critical,CA:FALSE");
  return read(name);
}

// An authority signed by the one named, which may sign others in turn.
function authority_signed_by(name: string, signer: string): Credentials {
  openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${name}`);
  writeFileSync(join(folder, `${name}.ext`), "basicConstraints=critical,CA:TRUE\n");
  openssl("x509", "-req", "-in", `${name}.csr`, "-CA", `${signer}.pem`, "-CAkey", `${signer}.key`, "-CAcreateserial", "-out", `${name}.pem`, "-days", "30", "-extfile", `${name}.ext`);
  return read(name);
}

// A certificate for 127.0.0.1 signed by the one named, sent without it.
function signed_by(name: string, signer: string): Credentials {
  openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=127.0.0.1");
  writeFileSync(join(folder, `${name}.ext`), "subjectAltName=IP:127.0.0.1\n");
  openssl("x509", "-req", "-in", `${name}.csr`, "-CA", `${signer}.pem`, "-CAkey", `${signer}.key`, "-CAcreateserial", "-out", `${name}.pem`, "-days", "30", "-extfile", `${name}.ext`);
  return read(name);
}

const servers: Server[] = [];

// A server of its own each time, so no kept connection or session carries a verdict from one case to the next.
function serve(credentials: Credentials, address = "127.0.0.1"): Promise<number> {
  const server = createServer(credentials, (_request, response) => response.end("hello"));
  servers.push(server);
  return new Promise((resolve) => server.listen(0, address, () => resolve((server.address() as AddressInfo).port)));
}

type Client = (host: string, port: number) => Promise<string>;

// Each of the three ways Node connects, answering "hello" or rejecting with the reason.
const clients: Record<string, Client> = {
  "tls.connect": (host, port) =>
    new Promise((resolve, reject) => {
      const socket = tls.connect({ host: host === "localhost" ? "127.0.0.1" : host, port, servername: isIP(host) ? undefined : host }, () => {
        socket.destroy();
        resolve("hello");
      });
      socket.once("error", reject);
    }),
  "https.request": (host, port) =>
    new Promise((resolve, reject) => {
      const sent = https_request({ host, port, path: "/", agent: false }, (reply) => {
        let body = "";
        reply.on("data", (chunk: Buffer) => (body += chunk.toString()));
        reply.on("end", () => resolve(body));
      });
      sent.once("error", reject);
      sent.end();
    }),
  fetch: async (host, port) => {
    // host is localhost, 127.0.0.1 or ::1, each served by this test.
    const url = new URL(`https://localhost:${port}/`);
    url.hostname = isIP(host) === 6 ? `[${host}]` : host;
    return (await fetch(url)).text();
  },
};

// The code a refusal carries, on the error itself or, from fetch, on its cause.
async function refusal(answer: Promise<string>): Promise<string | undefined> {
  const error = (await answer.then(() => null, (thrown: unknown) => thrown)) as { code?: string; cause?: { code?: string } } | null;
  return error === null ? "reached" : (error.code ?? error.cause?.code);
}

let home: Credentials;
let ipv4: Credentials;
let ipv6: Credentials;
let long_chain: Credentials;
let trust: CertificateTrust;

beforeAll(async () => {
  home = signing_self_signed("home");
  // An authority the user never trusted, standing in for a public one.
  openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "authority.key", "-out", "authority.pem", "-days", "30", "-subj", "/CN=Some Authority", "-addext", "basicConstraints=critical,CA:TRUE");
  const port = await serve(home);
  // Twelve authorities between home and the leaf, two more than the pin check once walked, all sent by the server.
  let signer = "home";
  const between: string[] = [];
  for (let step = 1; step <= 12; step++) {
    between.unshift(authority_signed_by(`step${step}`, signer).cert);
    signer = `step${step}`;
  }
  const leaf = signed_by("deep", signer);
  long_chain = { key: leaf.key, cert: [leaf.cert, ...between].join("") };
  trust = create_certificate_trust({ file: join(folder, "trusted-certificates.json"), use_in_node: true });
  await trust_what_is_served(`https://localhost:${port}/`);
  ipv4 = self_signed_for("ipv4", "IP:127.0.0.1");
  await trust_what_is_served(`https://127.0.0.1:${await serve(ipv4)}/`);
  ipv6 = self_signed_for("ipv6", "IP:::1");
  await trust_what_is_served(`https://[::1]:${await serve(ipv6, "::1")}/`);
});

// Trusts the certificate the server at the URL shows, as the user's choice in the dialog does.
async function trust_what_is_served(url: string): Promise<void> {
  const check = (await trust.methods.check_certificate(url))!;
  await trust.methods.trust_certificate(url, check.chain[0]!.fingerprint);
}

afterAll(() => {
  for (const server of servers) server.close();
});

describe.each(Object.entries(clients))("a trusted certificate through %s", (_name, connect) => {
  it("reaches the server showing it for its own host", async () => {
    expect(await connect("localhost", await serve(home))).toBe("hello");
  });

  it("refuses a certificate it signed for another host", async () => {
    expect(await refusal(connect("127.0.0.1", await serve(signed_by("other", "home"))))).toBe("ERR_TLS_CERT_NOT_PINNED");
  });

  it("refuses it shown for another host it names", async () => {
    expect(await refusal(connect("127.0.0.1", await serve(home)))).toBe("ERR_TLS_CERT_NOT_PINNED");
  });

  // Each was trusted at a URL with a port of its own, and is reached by the bare address, with no name sent.
  it("reaches a certificate trusted for an IPv4 or an IPv6 address", async () => {
    expect(await connect("127.0.0.1", await serve(ipv4))).toBe("hello");
    expect(await connect("::1", await serve(ipv6, "::1"))).toBe("hello");
  });

  it("refuses a chain longer than any it once walked that leads to a trusted certificate", async () => {
    expect(await refusal(connect("127.0.0.1", await serve(long_chain)))).toBe("ERR_TLS_CERT_NOT_PINNED");
  });
});

describe("the pin check", () => {
  it("holds for tls.connect given a port and host with no options", async () => {
    const port = await serve(signed_by("positional", "home"));
    const answer = new Promise<string>((resolve, reject) => {
      const socket = (tls.connect as (...args: unknown[]) => tls.TLSSocket)(port, "127.0.0.1", () => {
        socket.destroy();
        resolve("hello");
      });
      socket.once("error", reject);
    });

    expect(await refusal(answer)).toBe("ERR_TLS_CERT_NOT_PINNED");
  });

  it("leaves a chain to another authority alone, as for any public site", async () => {
    const port = await serve(signed_by("public", "authority"));
    // Stands in for an authority the system trusts.
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), read("authority").cert]);

    for (const connect of Object.values(clients)) expect(await connect("127.0.0.1", port)).toBe("hello");
  });

  it("runs a caller's own identity check first, with its own authorities, and still holds the pin", async () => {
    const port = await serve(signed_by("own", "authority"));
    const named: string[] = [];
    const connect = (ca: string, at: number) =>
      new Promise<string>((resolve, reject) => {
        const socket = tls.connect({ host: "127.0.0.1", port: at, ca: [ca], checkServerIdentity: (host, peer) => {
          named.push(host);
          return tls.checkServerIdentity(host, peer);
        } }, () => {
          resolve(socket.authorized ? "hello" : "unauthorized");
          socket.destroy();
        });
        socket.once("error", reject);
      });

    expect(await connect(read("authority").cert, port)).toBe("hello");
    expect(named).toEqual(["127.0.0.1"]);
    // A trusted certificate given as the caller's own authority is held to its pin all the same.
    expect(await refusal(connect(home.cert, await serve(signed_by("own_home", "home"))))).toBe("ERR_TLS_CERT_NOT_PINNED");
  });

  it("holds the pin for a caller's own secure context, which uses the default authorities", async () => {
    const port = await serve(signed_by("context", "home"));
    const answer = new Promise<string>((resolve, reject) => {
      const socket = tls.connect({ host: "127.0.0.1", port, secureContext: tls.createSecureContext({}) }, () => {
        socket.destroy();
        resolve("hello");
      });
      socket.once("error", reject);
    });

    expect(await refusal(answer)).toBe("ERR_TLS_CERT_NOT_PINNED");
  });

  it("refuses a certificate once it is forgotten, on every path", async () => {
    trust.methods.forget_certificate("localhost");

    for (const connect of Object.values(clients)) expect(await refusal(connect("localhost", await serve(home)))).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
  });
});
