// A server's GitHub App in Settings: the App and where it came from, where it is installed, and whether its tokens read
// public repositories it is not installed on; with no App, a way to make one through GitHub's manifest flow, the
// browser posting the manifest itself so GitHub never needs to reach the server; and Disconnect for one made here.
// The app loads the view (`server/github_app`'s `view()`) and passes its calls.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useState } from "react";

import type { GithubAppView, ManifestStart } from "../../github_app_protocol.ts";
import { confirm_dialog } from "./dialog.tsx";
import { Facts, SettingRow } from "./layout.tsx";
import { Age } from "./time.tsx";
import { show_error, toast } from "./toasts.tsx";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface GithubAppSettingsProps {
  app: GithubAppView;
  // Asks the server to start the manifest flow for this page's origin; the organisation is null for the person's own account.
  start: (origin: string, organization: string | null) => Promise<ManifestStart>;
  disconnect: () => Promise<void>;
  // The app's name, as in "a private App for X-Tasks".
  app_name: string;
  // How the environment names the App, such as "X_TASKS_GITHUB_APP_ID", shown as where it came from.
  environment_name?: string;
  // Whether the server tries a public repository (`probe_repository`), so the row shows before the first try too.
  probes_public_read?: boolean;
  // What a refused public read means for the app, such as "so they are read anonymously".
  public_read_refused?: string;
}

// ── Manifest ─────────────────────────────────────────────────────────────────

// Posts the manifest to GitHub in this browser, leaving the page.
export function post_manifest({ action, manifest }: ManifestStart): void {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = manifest;
  form.append(field);
  document.body.append(form);
  form.submit();
}

// ── Section ──────────────────────────────────────────────────────────────────

export function GithubAppSettings({ app, start, disconnect, app_name, environment_name, probes_public_read = false, public_read_refused }: GithubAppSettingsProps) {
  const [organization, set_organization] = useState("");

  async function make(): Promise<void> {
    try {
      const trimmed = organization.trim();
      post_manifest(await start(window.location.origin, trimmed === "" ? null : trimmed));
    } catch (error) {
      show_error(error);
    }
  }

  if (!app.connected || app.app === null) {
    return (
      <>
        {app.error === null ? null : <p className="tone-bad" role="alert">{app.error}</p>}
        {app.source === "environment" ? null : (
          <SettingRow label="Make the App" hint={`Opens GitHub to make a private App for ${app_name}, then to install it on your repositories. Leave the organisation empty to make it under your own account. Admins only.`}>
            <input type="text" aria-label="Organisation" placeholder="Organisation (optional)" value={organization} onChange={(event) => set_organization(event.currentTarget.value)} />
            <button type="button" onClick={() => void make()}>Make GitHub App</button>
          </SettingRow>
        )}
      </>
    );
  }

  const found = app.app;
  const forget = () => confirm_dialog({
    title: "Disconnect the GitHub App",
    message: `Forget ${found.name}? It stays on GitHub until you delete it there.`,
    confirm_label: "Disconnect",
    danger: true,
    run: async () => {
      try {
        await disconnect();
        toast("GitHub App disconnected", { tone: "good" });
      } catch (error) {
        show_error(error);
      }
    },
  });
  const read = app.public_read;
  const from = app.source === "environment" ? `The server's environment${environment_name === undefined ? "" : ` (${environment_name})`}` : "Made on this page";
  const installed = app.installations.length === 0
    ? "Nowhere yet"
    : app.installations.map((installation) => `${installation.account} (${installation.repository_selection === "all" ? "all repositories" : "selected repositories"})`).join(", ");

  return (
    <>
      <Facts
        rows={[
          ["App", <a href={found.html_url} target="_blank" rel="noreferrer">{found.name}</a>],
          ["From", from],
          ["Installed on", installed],
          read === null ? (probes_public_read ? ["Public repositories", "Not tried yet: install the App first"] : null) : ["Public repositories", (
            <span className={read.works ? undefined : "tone-warn"}>
              {read.works ? `Read with the App's token: ${read.detail}` : `Refused${public_read_refused === undefined ? "" : `, ${public_read_refused}`}: ${read.detail}`} (<Age epoch={read.checked_epoch} />)
            </span>
          )],
        ]}
      />
      <SettingRow label="Install" hint="Add the App to another account or organisation, or choose its repositories.">
        <a href={found.install_url} target="_blank" rel="noreferrer">Install on GitHub</a>
      </SettingRow>
      {app.source === "page" ? (
        <SettingRow label="Disconnect" hint="Forgets the App here. Admins only.">
          <button type="button" className="danger" onClick={forget}>Disconnect</button>
        </SettingRow>
      ) : null}
    </>
  );
}
