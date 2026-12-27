// What a phone's daemon answers, and the page's words for it, apart from the plugin so Settings can show it without
// loading Capacitor. phone_daemon_entry answers it; phone_daemon reads it.

// What GET /health answers.
export interface PhoneDaemonHealth {
  app_id: string;
  pid: number;
  versions: Record<string, string | undefined>;
  sqlite: { version: string; file: string };
  uptime_ms: number;
}

// How one of the run-time permissions the app declares stands: "denied" may be asked for again, "denied_for_good" only
// changes in Android's settings, and "not_needed" is one there is nothing to ask for, off a phone or on an Android without it.
export type PhonePermissionState = "granted" | "not_asked" | "denied" | "denied_for_good" | "not_needed";

// What the page learned of its daemon, for Settings → About.
export type PhoneDaemonCheck = { answered: true; port: number; health: PhoneDaemonHealth } | { answered: false; error: string };

// One line for it, such as "Node 24.22.1 (24.22.1-2), SQLite 3.53.4, on 127.0.0.1:41234".
export function phone_daemon_words(check: PhoneDaemonCheck): string {
  if (!check.answered) return `Not answering: ${check.error}`;
  const { versions, sqlite } = check.health;
  const mobile = versions.mobile ? ` (${versions.mobile})` : "";
  return `Node ${versions.node ?? "?"}${mobile}, SQLite ${sqlite.version}, on 127.0.0.1:${check.port}`;
}
