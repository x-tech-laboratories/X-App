// "Let other web UIs reach this daemon": a desktop daemon's own web UI and calls on the network, off unless turned on,
// behind the owner password and always over https, so a browser, the phone app or another computer's desktop app can
// work on this computer, such as on files only it holds. The certificate is the daemon's own unless the user gives
// one. It is apart from sync, which runs between daemons on libp2p and shares no address, port or password with it.

// ── Settings ─────────────────────────────────────────────────────────────────

export interface RemoteAccessSettings {
  enabled: boolean;
  // The address to listen on, such as 0.0.0.0 for every network or a VPN's own address.
  host: string;
  port: number;
  // The user's own https certificate and key files; both empty for the daemon's own self-signed one.
  certificate_file: string;
  key_file: string;
}

// Off, on every network, at the port given, such as the app's web server's, with the daemon's own certificate.
export function remote_access_defaults(port: number): RemoteAccessSettings {
  return { enabled: false, host: "0.0.0.0", port, certificate_file: "", key_file: "" };
}

const host_pattern = /^[A-Za-z0-9.:[\]_-]+$/;

// Settings saved on the computer, each default where it is missing or damaged.
export function read_remote_access(saved: unknown, default_port: number): RemoteAccessSettings {
  const defaults = remote_access_defaults(default_port);
  const fields = (saved ?? {}) as Partial<Record<keyof RemoteAccessSettings, unknown>>;
  const port = Number(fields.port);
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  return {
    enabled: fields.enabled === true,
    host: typeof fields.host === "string" && host_pattern.test(fields.host.trim()) ? fields.host.trim() : defaults.host,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : defaults.port,
    certificate_file: text(fields.certificate_file),
    key_file: text(fields.key_file),
  };
}

// Why the settings cannot be used as they are, or "" when they can.
export function remote_access_problem(settings: RemoteAccessSettings, has_password: boolean): string {
  if (!settings.enabled) return "";
  if (!has_password) return "Set the owner password first, so a device can sign in.";
  if ((settings.certificate_file === "") !== (settings.key_file === "")) return "Give both the certificate and its key, or neither.";
  return "";
}

// ── Calls ────────────────────────────────────────────────────────────────────

export interface RemoteAccessStatus {
  settings: RemoteAccessSettings;
  // Whether the owner's password is set, with which other devices sign in.
  has_password: boolean;
  // The address other devices reach, such as https://0.0.0.0:7760, or "" while not listening.
  listening: string;
  // Why it is not listening though turned on; "" otherwise.
  problem: string;
  // The SHA-256 fingerprint of the certificate it serves, for a browser or phone to check on first use; "" before one
  // was made or read.
  fingerprint?: string;
}

// Answered only over the daemon's own socket, so only this computer's user changes who may connect.
export interface RemoteAccessMethods {
  get_remote_access: () => RemoteAccessStatus;
  set_remote_access: (settings: RemoteAccessSettings) => Promise<RemoteAccessStatus>;
  // Sets the owner's password, or changes it.
  set_remote_password: (password: string) => Promise<RemoteAccessStatus>;
}

export const remote_access_method_names = ["get_remote_access", "set_remote_access", "set_remote_password"] as const satisfies readonly (keyof RemoteAccessMethods)[];

// The calls as a page makes them, each answering later.
export type RemoteAccessClient = { [Name in keyof RemoteAccessMethods]: (...args: Parameters<RemoteAccessMethods[Name]>) => Promise<Awaited<ReturnType<RemoteAccessMethods[Name]>>> };
