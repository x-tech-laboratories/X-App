// Helpers an app's tests share when they reach servers and repositories for real, on this machine alone: a free port
// on the loopback address, throwaway folders, a git checkout with one commit, and a certificate that signs itself for
// localhost, as a home server's often does. The checkout needs git and the certificate openssl on the PATH.

// ── Imports ──────────────────────────────────────────────────────────────────

import { execFileSync } from "node:child_process";
import { request } from "node:https";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── Ports and folders ────────────────────────────────────────────────────────

// A port nothing listens on, found by asking for any port on the loopback address.
export function free_port(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

// A new empty folder under the system's temporary folder, its name starting with the one given.
export function temp_folder(name: string): string {
  return mkdtempSync(join(tmpdir(), `${name}-`));
}

// A throwaway git checkout on branch main with one commit holding a README, as a test's stand-in repository.
export function make_checkout(name = "checkout"): string {
  const folder = temp_folder(name);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], { cwd: folder, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(folder, "README.md"), "# Test\n");
  git("add", ".");
  git("commit", "-q", "-m", "chore: start");
  return folder;
}

// ── Certificates ─────────────────────────────────────────────────────────────

// A certificate that signs itself for localhost and 127.0.0.1, valid for a month, and its key, in a folder of their own.
export function self_signed_certificate(): { certificate_file: string; key_file: string } {
  const folder = temp_folder("certificate");
  const certificate_file = join(folder, "server.pem");
  const key_file = join(folder, "server.key");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", key_file, "-out", certificate_file, "-days", "30", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  return { certificate_file, key_file };
}

// ── Daemons' own certificates ────────────────────────────────────────────────

// Whether a URL's host is this machine: localhost, a name under .localhost, 127.0.0.0/8 or ::1.
export function is_loopback_url(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return host === "::1";
}

// A fetch for a daemon on this machine that serves its web UI with a certificate it made itself, as a browser does once
// the user trusted it; only for tests, as it checks no certificate at all.
export function fetch_own_daemon(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  // It checks no certificate, so it reaches this machine alone, and never sends anything elsewhere unchecked.
  if (!is_loopback_url(url)) return Promise.reject(new Error(`fetch_own_daemon reaches only a daemon on this machine, not ${url}`));
  return new Promise((resolve, reject) => {
    // oxlint-disable-next-line x-app/no-insecure-tls -- tests only, a daemon's own certificate
    const sent = request(url, { method: init.method ?? "GET", headers: init.headers ?? {}, rejectUnauthorized: false }, (reply) => {
      const chunks: Buffer[] = [];
      reply.on("data", (chunk: Buffer) => chunks.push(chunk));
      reply.on("end", () => {
        const body = Buffer.concat(chunks);
        resolve(new Response(reply.statusCode === 204 ? null : body, { status: reply.statusCode ?? 0, headers: Object.entries(reply.headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value] as [string, string]])) }));
      });
    });
    sent.on("error", reject);
    if (init.body !== undefined) sent.write(init.body);
    sent.end();
  });
}
