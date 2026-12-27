// The base app's electron-builder config: a desktop app's AppImage and Flatpak bundle for Linux outside Nix, built from
// electron-vite's out/ and the app's resources/. The Flatpak keeps its data in ~/.config/<id>, as the other builds do,
// so moving between them keeps the data, and may write the login entry that starts the app in the background.

import { named_launcher_actions, type LauncherAction } from "./launcher_actions.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface ElectronBuilderOptions {
  // The app's id and name, such as "x-notes" and "X-Notes"; the id names the program, the files and the data folder.
  id: string;
  name: string;
  // Its reverse-domain id, the Capacitor appId where the app has one, such as "com.xtechlaboratories.xnotes".
  app_id: string;
  // One line for the menu, such as "Notes and their links".
  comment: string;
  // freedesktop.org categories, such as ["Office"]; Utility unless given.
  categories?: readonly string[];
  // The scheme of the app's links, such as "x-notes", which the desktop entry opens in the app.
  link_scheme?: string;
  // The pages offered on a right click of the app's icon, for an app with links.
  launcher_actions?: readonly LauncherAction[];
  // The icon's PNG in the app's folder; resources/icon.png unless given.
  icon?: string;
  // Who the packages are by.
  copyright?: string;
  // What else the Flatpak may reach, such as "--system-talk-name=org.bluez" or "--socket=pulseaudio".
  flatpak_permissions?: readonly string[];
}

// ── Config ───────────────────────────────────────────────────────────────────

export function electron_builder_config(options: ElectronBuilderOptions): Record<string, unknown> {
  const categories = options.categories ?? ["Utility"];
  const actions = options.link_scheme ? named_launcher_actions(options.launcher_actions ?? []) : [];
  // Each package starts the app by a program of its own, which electron-builder puts in the main entry only.
  const actions_run_by = (program: string): Record<string, unknown> =>
    actions.length === 0 ? {} : { desktopActions: Object.fromEntries(actions.map(({ id, label, opens }) => [id, { Name: label, Exec: `${program} ${options.link_scheme}://${opens}` }])) };
  return {
    appId: options.app_id,
    productName: options.name,
    executableName: options.id,
    copyright: options.copyright ?? "X-Tech Laboratories",
    directories: { output: "dist" },
    files: ["out/main/**", "out/preload/**", "out/renderer/**", "resources/**", "package.json"],
    ...(options.link_scheme ? { protocols: [{ name: `${options.name} link`, schemes: [options.link_scheme] }] } : {}),
    linux: {
      target: ["AppImage", "flatpak"],
      category: categories[0],
      icon: options.icon ?? "resources/icon.png",
      synopsis: options.comment,
      desktop: { entry: { Name: options.name, Comment: options.comment, Categories: `${categories.join(";")};`, ...(actions.length ? { Actions: `${actions.map(({ id }) => id).join(";")};` } : {}) } },
    },
    appImage: { artifactName: `${options.id}-\${arch}.AppImage`, ...(actions.length ? { desktop: actions_run_by("AppRun --no-sandbox") } : {}) },
    flatpak: {
      artifactName: `${options.id}-\${arch}.flatpak`,
      // The window's class in a Flatpak is the Flatpak's id, which run_desktop names its desktop file by.
      desktop: { entry: { StartupWMClass: options.app_id }, ...actions_run_by("electron-wrapper") },
      runtimeVersion: "25.08",
      baseVersion: "25.08",
      finishArgs: [
        "--share=ipc",
        "--share=network",
        "--socket=x11",
        "--socket=wayland",
        "--device=dri",
        "--talk-name=org.freedesktop.Notifications",
        // VSCode's terminal exports this, which makes Electron run as bare node.
        "--unset-env=ELECTRON_RUN_AS_NODE",
        // The same data folder the other builds use, so switching between them keeps the data.
        `--filesystem=xdg-config/${options.id}:create`,
        // The login entry that starts the app in the background.
        "--filesystem=xdg-config/autostart:create",
        ...(options.flatpak_permissions ?? []),
      ],
    },
  };
}
