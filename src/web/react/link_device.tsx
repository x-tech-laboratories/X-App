// The browser's side of signing a device in on the server's page: the device shows a code and opens
// `#/link-device?code=…`, the user signs in here as usual (a password, single sign-on or a second factor), and approves
// the device after checking it shows the same code. The code is kept through the sign-in, which may leave the page.

import { useEffect } from "react";

import { confirm_dialog } from "./dialog.tsx";
import { toast } from "./toasts.tsx";

const kept_code_key = "x-app-link-device";

// Keeps the code a link to `#/link-device?code=…` carries, so it survives signing in, and clears it from the address.
export function keep_link_code(where: Pick<Location, "hash"> = location, storage?: Pick<Storage, "setItem">): void {
  const match = /^#\/link-device\?(.*)$/.exec(where.hash);
  const code = match ? new URLSearchParams(match[1]).get("code") : null;
  if (!code) return;
  try {
    // Read in here, since a browser that refuses the page its storage throws at the name itself.
    (storage ?? sessionStorage).setItem(kept_code_key, code);
  } catch {
    // A browser that keeps nothing for the page asks again after the sign-in.
  }
  where.hash = "#/";
}

interface PendingDevice {
  device: string;
  code: string;
}

async function answer_of(response: Response): Promise<unknown> {
  const answer = (await response.json().catch(() => ({}))) as { error?: unknown };
  if (!response.ok) throw new Error(typeof answer.error === "string" ? answer.error : `The server answered ${response.status}.`);
  return answer;
}

// Placed once the user is signed in; asks them to approve the device waiting with the kept code, if any.
export function DeviceLinkPrompt({ api_prefix = "/api", storage }: { api_prefix?: string; storage?: Pick<Storage, "getItem" | "removeItem"> }) {
  useEffect(() => {
    let code: string | null = null;
    try {
      const kept = storage ?? sessionStorage;
      code = kept.getItem(kept_code_key);
      kept.removeItem(kept_code_key);
    } catch {
      return;
    }
    if (!code) return;
    void fetch(`${api_prefix}/login/device/pending?code=${encodeURIComponent(code)}`, { credentials: "same-origin" })
      .then(answer_of)
      .then((answer) => {
        const pending = answer as PendingDevice;
        confirm_dialog({
          title: `Link ${pending.device}?`,
          message: `Approve only if ${pending.device} shows the code ${pending.code}. It gets a token of its own on your account, which you can revoke under Your account, and starts syncing with this server.`,
          confirm_label: "Link device",
          run: async () => {
            await answer_of(await fetch(`${api_prefix}/login/device/approve`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pending.code }) }));
            toast(`Linked. ${pending.device} finishes signing in on its own.`, { tone: "good" });
          },
        });
      })
      .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: "bad" }));
  }, [api_prefix, storage]);
  return null;
}
