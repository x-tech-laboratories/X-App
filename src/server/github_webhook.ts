// GitHub's webhooks on top of `forge_webhook`: a delivery counts only when signed with X-Hub-Signature-256 under the
// app's secret, never by a bearer token or another forge's header; an address that keeps failing waits; a delivery id
// seen before is answered without being passed on again; and of each delivery only the repository and the pull
// requests, branches and issues it names are kept, each checked for shape, for the app to look up for itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { IncomingHttpHeaders } from "node:http";

import { delivery_id_of, github_target_events, targets_of } from "../github_targets.ts";
import { AddressLockout, is_signed, parse_payload, type WebhookAnswer } from "./forge_webhook.ts";

export { github_target_events, is_repository_name, repository_of, delivery_id_of, targets_of, read_targets, type WebhookTargets } from "../github_targets.ts";
import type { WebhookTargets } from "../github_targets.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface GitHubDelivery {
  // GitHub's id for the delivery, from X-GitHub-Delivery, or "" when it gave none.
  delivery_id: string;
  // Lowercase, such as "pull_request" or "ping".
  event: string;
  targets: WebhookTargets;
}

export interface GitHubReceiverOptions {
  // The secret deliveries are signed with, read afresh for each, or "" while there is none.
  secret: () => string;
  // The events passed on; a ping is always answered and passed on too.
  events?: readonly string[];
  // Hears each new delivery once.
  on_delivery: (delivery: GitHubDelivery) => void;
  lockout?: AddressLockout;
  // How many delivery ids are remembered to answer a replay.
  remembered?: number;
  // The words of a refusal for a delivery not signed with the secret.
  unsigned_text?: string;
}

// ── Addresses ────────────────────────────────────────────────────────────────

// A public address as saved: http or https with a host and maybe a path, no query, fragment or user; anything else throws.
export function read_public_url(typed: string): string {
  const trimmed = typed.trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Give the address GitHub reaches this server at, such as https://example.org.");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.search || url.hash || url.username || url.password) throw new Error("The address is http or https with a host and a path, and nothing more.");
  return trimmed;
}

// The payload URL for a public address and the route's path, or "" when no address is given.
export function payload_url_of(public_url: string, path: string): string {
  const trimmed = public_url.trim().replace(/\/+$/, "");
  return trimmed ? `${trimmed}${path}` : "";
}

// ── Receiving ────────────────────────────────────────────────────────────────

// Answers deliveries as `register_webhook_route`'s receive.
export function create_github_receiver({ secret, events = github_target_events, on_delivery, lockout = new AddressLockout(), remembered = 1000, unsigned_text = "The delivery is not signed with this server's webhook secret." }: GitHubReceiverOptions): (address: string, headers: IncomingHttpHeaders, body: Buffer) => WebhookAnswer {
  // Delivery ids already taken, oldest first, so a replayed delivery is answered without being passed on again.
  const seen = new Set<string>();

  return (address, headers, body) => {
    if (lockout.is_locked(address)) return { status: 429, body: { message: "Too many deliveries were not signed; try again later." } };
    const key = secret();
    const signature = headers["x-hub-signature-256"];
    if (key === "" || typeof signature !== "string" || !is_signed({ "x-hub-signature-256": signature }, body, key)) {
      lockout.fail(address);
      return { status: 401, body: { message: unsigned_text } };
    }
    lockout.succeed(address);

    const header = headers["x-github-event"];
    const event = typeof header === "string" ? header.toLowerCase() : "";
    const targets = event === "ping" || events.includes(event) ? targets_of(event, parse_payload(body, headers["content-type"])) : null;
    if (targets === null) return { status: 204, body: { message: "" } };

    const delivery_id = delivery_id_of(headers["x-github-delivery"]);
    if (delivery_id && seen.has(delivery_id)) return { status: 200, body: { message: "Already received." } };
    if (delivery_id) {
      seen.add(delivery_id);
      if (seen.size > remembered) seen.delete(seen.values().next().value!);
    }
    on_delivery({ delivery_id, event, targets });
    return { status: 202, body: { message: event === "ping" ? "Pong." : "Received." } };
  };
}
