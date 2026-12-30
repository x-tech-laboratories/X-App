// The light, dark or system theme, kept in this browser or the app's own settings, and set as data-theme on the page.

export type Theme = "system" | "light" | "dark";

// What a device picks: a theme of its own, "system" being the device's, or the one synced between the user's devices.
export type DeviceTheme = Theme | "synced";

// In the order a button steps through them.
const themes: readonly Theme[] = ["light", "dark", "system"];

export function is_theme(value: unknown): value is Theme {
  return themes.includes(value as Theme);
}

// The synced setting as a theme: what is no theme counts as the device's own, and one that is not there stays unknown.
export function read_synced_theme(value: unknown): Theme | undefined {
  if (value === undefined) return undefined;
  return is_theme(value) ? value : "system";
}

export interface ThemeChoice<Choice extends DeviceTheme = Theme> {
  get(): Choice;
  set(theme: Choice): void;
  // Returns the function that stops listening.
  on_change(listener: (theme: Choice) => void): () => void;
  // Sets the theme on the page, the saved one when none is given.
  apply(theme?: Theme): void;
  // What it offers, in the order a button steps through them; light, dark and system unless set.
  readonly choices?: readonly Choice[];
  // True when the server pins the theme, so the page offers no way to change it.
  readonly pinned?: boolean;
}

// The page's theme, where system leaves it to the device.
function set_page_theme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

// Where the choice is kept, such as the app's own settings; nothing read means the system theme.
export interface ThemeStorage {
  read(): Theme | undefined;
  write(theme: Theme): void;
}

// The choice kept in this browser under the storage key, such as "x-nix-theme".
export function local_theme_storage(storage_key: string): ThemeStorage {
  return {
    read: () => {
      try {
        const saved = localStorage.getItem(storage_key);
        return saved === "light" || saved === "dark" ? saved : undefined;
      } catch {
        return undefined;
      }
    },
    write: (theme) => {
      try {
        if (theme === "system") localStorage.removeItem(storage_key);
        else localStorage.setItem(storage_key, theme);
      } catch {
        // Without storage the choice lasts until the page is closed.
      }
    },
  };
}

// The choice kept under a storage key in this browser, or in the storage the app hands over.
export function theme_choice(where: string | ThemeStorage): ThemeChoice {
  const storage = typeof where === "string" ? local_theme_storage(where) : where;
  const listeners = new Set<(theme: Theme) => void>();

  const get = (): Theme => storage.read() ?? "system";

  const apply = (theme: Theme = get()): void => {
    set_page_theme(theme);
    for (const listener of listeners) listener(theme);
  };

  const set = (theme: Theme): void => {
    storage.write(theme);
    apply(theme);
  };

  return { get, set, apply, on_change: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  } };
}

// The one a button steps to from this one: light, dark, system, or the choices given in their order.
export function next_theme(theme: Theme): Theme;
export function next_theme(theme: DeviceTheme, choices?: readonly DeviceTheme[]): DeviceTheme;
export function next_theme(theme: DeviceTheme, choices: readonly DeviceTheme[] = themes): DeviceTheme {
  return choices[(choices.indexOf(theme) + 1) % choices.length]!;
}

// ── This device's theme ──────────────────────────────────────────────────────

export interface DeviceThemeOptions {
  // Whether the app's devices sync, so this one may follow the theme they share.
  syncs: boolean;
  // Whether an older version of the app kept the synced theme, rather than this device's own, under `<app>-theme`.
  was_synced?: boolean;
}

export interface DeviceThemeChoice extends ThemeChoice<DeviceTheme> {
  readonly choices: readonly DeviceTheme[];
  // What the page shows: the pick, or for "synced" the synced theme as last seen here, the device's until one was seen.
  shown(): Theme;
  // True while the page follows a synced theme this device has not seen yet.
  awaits_synced(): boolean;
  // Keeps the synced theme for the next start, and shows it at once when this device follows it.
  take_synced(theme: Theme): void;
  // Takes up a pick made in another window or tab of this device; returns the function that stops it.
  follow_other_windows(): () => void;
}

function read_kept(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Without storage it lasts until the page is closed.
  }
}

// This device's pick among light, dark, system and, in an app that syncs, synced, which a device starts on.
export function device_theme_choice(app_id: string, { syncs, was_synced = false }: DeviceThemeOptions): DeviceThemeChoice {
  const pick_key = `${app_id}-theme-choice`;
  const synced_key = `${app_id}-theme-synced`;
  const choices: readonly DeviceTheme[] = syncs ? [...themes, "synced"] : themes;
  const first_pick: DeviceTheme = syncs ? "synced" : "system";
  const listeners = new Set<(theme: DeviceTheme) => void>();

  // The light or dark an older version kept here goes on showing: as the synced theme where it was that, else as this device's own.
  const earlier = local_theme_storage(`${app_id}-theme`).read();
  if (earlier && read_kept(pick_key) === null) {
    const followed = syncs && was_synced;
    if (followed) keep(synced_key, earlier);
    keep(pick_key, followed ? "synced" : earlier);
  }

  const read_pick = (): DeviceTheme => choices.find((each) => each === read_kept(pick_key)) ?? first_pick;
  let picked = read_pick();
  let synced = themes.find((each) => each === read_kept(synced_key));

  const shown = (): Theme => (picked === "synced" ? (synced ?? "system") : picked);

  const apply = (theme: Theme = shown()): void => {
    set_page_theme(theme);
    for (const listener of listeners) listener(picked);
  };

  return {
    choices,
    shown,
    apply,
    get: () => picked,
    set: (theme) => {
      picked = theme;
      keep(pick_key, theme);
      apply();
    },
    on_change: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    awaits_synced: () => picked === "synced" && synced === undefined,
    take_synced: (theme) => {
      synced = theme;
      keep(synced_key, theme);
      if (picked === "synced") apply();
    },
    follow_other_windows: () => {
      const take_up = (event: StorageEvent): void => {
        if (event.key !== pick_key) return;
        picked = read_pick();
        apply();
      };
      window.addEventListener("storage", take_up);
      return () => window.removeEventListener("storage", take_up);
    },
  };
}

// The same choice on a page that reaches no data yet, so it offers no synced theme and calls it the device's until one is picked.
export function without_synced(choice: DeviceThemeChoice): ThemeChoice {
  const own = (theme: DeviceTheme): Theme => (theme === "synced" ? "system" : theme);
  return { get: () => own(choice.get()), set: choice.set, apply: choice.apply, on_change: (listener) => choice.on_change((theme) => listener(own(theme))) };
}

// ── Host theme ───────────────────────────────────────────────────────────────

// Inside a host that hands over its own colours as --sidebar-* variables, such as the Linux sidebar, the page takes them; says whether it did.
export function follow_host_theme(): boolean {
  const is_hosted = getComputedStyle(document.documentElement).getPropertyValue("--sidebar-bg").trim() !== "";
  document.documentElement.classList.toggle("follows-host-theme", is_hosted);
  return is_hosted;
}

// ── Server theme ─────────────────────────────────────────────────────────────

// What a server's config says of the page's look: a scheme pinned for every browser, and Halon tokens set to other
// colours, such as { accent: "#7c3aed" }, in both schemes.
export interface ServerTheme {
  scheme: Theme | null;
  colors: Record<string, string>;
}

const token_name = /^[a-z][a-z0-9-]*$/;

// The config's theme block as a server theme, leaving out what is not a scheme, a token name or a colour.
export function read_server_theme(value: unknown): ServerTheme {
  const block = typeof value === "object" && value !== null ? (value as { scheme?: unknown; colors?: unknown }) : {};
  const scheme = block.scheme === "light" || block.scheme === "dark" || block.scheme === "system" ? block.scheme : null;
  const colors: Record<string, string> = {};
  if (typeof block.colors === "object" && block.colors !== null) {
    for (const [name, color] of Object.entries(block.colors)) {
      if (token_name.test(name) && typeof color === "string" && /^[#a-zA-Z0-9(),.%\s-]+$/.test(color)) colors[name] = color.trim();
    }
  }
  return { scheme, colors };
}

// The scheme the server pins, which a pick does not change, so the page shows that scheme alone and no theme switch.
export function pinned_theme_choice(theme: Theme): ThemeChoice {
  return { ...theme_choice({ read: () => (theme === "system" ? undefined : theme), write: () => undefined }), pinned: true };
}

// Sets the server's colours on the page's root, where they win over both schemes' tokens.
export function apply_theme_colors(colors: Readonly<Record<string, string>>, root: HTMLElement = document.documentElement): void {
  for (const [name, color] of Object.entries(colors)) root.style.setProperty(`--${name}`, color);
}
