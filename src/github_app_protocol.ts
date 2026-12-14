// What a server's GitHub App looks like to its page: the App, where it is installed, and whether its installation
// tokens read public repositories it is not installed on. `server/github_app` answers it and
// `web/react/github_app_settings` draws it. No `node:` or DOM imports.

// ── Shapes ───────────────────────────────────────────────────────────────────

// One account or organisation the App is installed on.
export interface GithubInstallation {
  id: number;
  // The account's login, such as "someone".
  account: string;
  repository_selection: "all" | "selected";
  html_url: string;
}

// Whether an installation token read a public repository the App is not installed on, as last tried.
export interface PublicRead {
  works: boolean;
  detail: string;
  checked_epoch: number;
}

// Where the App came from: the server's environment, made on the page, or none.
export type GithubAppSource = "environment" | "page";

// The server's GitHub App as Settings shows it.
export interface GithubAppView {
  connected: boolean;
  source: GithubAppSource | null;
  app: { id: string; name: string; slug: string; html_url: string; owner: string | null; install_url: string } | null;
  installations: GithubInstallation[];
  // Null until the App is installed somewhere, or when the app tries no public repository.
  public_read: PublicRead | null;
  // Why the App cannot be used, or null.
  error: string | null;
}

// What starting the manifest flow answers: where the browser posts the manifest, and the manifest as JSON.
export interface ManifestStart {
  action: string;
  manifest: string;
}
