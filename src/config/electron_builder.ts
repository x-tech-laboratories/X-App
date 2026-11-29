// The base app's electron-builder config: a desktop app's AppImage and Flatpak bundle for Linux outside Nix, built from
// electron-vite's out/ and the app's resources/. The Flatpak keeps its data in ~/.config/<id>, as the other builds do,
// so moving between them keeps the data, and may write the login entry that starts the app in the background.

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
  // Who the packages are by.
  copyright?: string;
  // What else the Flatpak may reach, such as "--system-talk-name=org.bluez" or "--socket=pulseaudio".
  flatpak_permissions?: readonly string[];
}

// ── Config ───────────────────────────────────────────────────────────────────

export function electron_builder_config(options: ElectronBuilderOptions): Record<string, unknown> {
  const categories = options.categories ?? ["Utility"];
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
      icon: "resources/icon.png",
      synopsis: options.comment,
      desktop: { entry: { Name: options.name, Comment: options.comment, Categories: `${categories.join(";")};` } },
    },
    appImage: { artifactName: `${options.id}-\${arch}.AppImage` },
    flatpak: {
      artifactName: `${options.id}-\${arch}.flatpak`,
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
