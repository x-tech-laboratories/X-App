#!/usr/bin/env node
// The `x-app-android [app folder]` command: an app's Android project, made and kept up to date from X-App, so no app
// keeps Capacitor's generated project by hand. It adds the project from Capacitor's template when the app has none,
// applies X-App's release settings (the version CI gives each build, and signing when the release key is present),
// lets the main activity open the app's links (such as a computer's code for a phone),
// draws the launcher icons from `resources/icon.svg`, and syncs the built page and plugins into it. Run it after the
// Android page is built, since Capacitor copies that page in.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { write_app_icons } from "./app_icons.ts";

// ── Release settings ─────────────────────────────────────────────────────────

// The line that applies X-App's release settings, from the app's own node_modules so it follows X-App's version.
export const release_line = `apply from: "../../node_modules/@x-tech-laboratories/x-app/config/android/release.gradle"`;

// Adds the release line to the app module's build file once, and says whether it had to.
export function apply_release_settings(app_folder: string): boolean {
  const build_file = join(app_folder, "android", "app", "build.gradle");
  const build = readFileSync(build_file, "utf8");
  if (build.includes(release_line)) return false;
  writeFileSync(build_file, `${build.trimEnd()}\n\n// X-App's release settings: the build's version and, when the key is present, its signature.\n${release_line}\n`);
  return true;
}

// ── Network security ─────────────────────────────────────────────────────────

// Servers need https; plain http goes only to the phone itself, which a computer reaches through `adb reverse` while
// testing. An app with a file of its own keeps it.
export const network_security_config = `<?xml version="1.0" encoding="utf-8"?>
<!-- Servers need https; plain http is allowed only to this phone itself, which a computer reaches through \`adb reverse\` while testing. -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">localhost</domain>
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
</network-security-config>
`;

const security_attribute = 'android:networkSecurityConfig="@xml/network_security_config"';

// Writes the rule where the app has none and points the manifest's application at it, and says whether it changed either.
export function apply_network_security(app_folder: string): boolean {
  const main = join(app_folder, "android", "app", "src", "main");
  const config_file = join(main, "res", "xml", "network_security_config.xml");
  let changed = false;
  if (!existsSync(config_file)) {
    mkdirSync(dirname(config_file), { recursive: true });
    writeFileSync(config_file, network_security_config);
    changed = true;
  }
  const manifest_file = join(main, "AndroidManifest.xml");
  const manifest = readFileSync(manifest_file, "utf8");
  if (!manifest.includes("android:networkSecurityConfig=")) {
    writeFileSync(manifest_file, manifest.replace(/<application\b/, `<application\n        ${security_attribute}`));
    changed = true;
  }
  return changed;
}

// ── Links ────────────────────────────────────────────────────────────────────

// The app's links, such as x-tasks://link?a=… from a computer's code for a phone, open the app: the scheme is the app's
// name in lower case, as its id is, such as "x-tasks" for X-Tasks.
export function link_scheme_of(app_name: string): string {
  return app_name.trim().toLowerCase().replace(/\s+/g, "-");
}

export function link_intent_filter(scheme: string): string {
  return `            <!-- The app's links, such as a computer's code for a phone scanned with the camera (X-App). -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="${scheme}" />
            </intent-filter>
`;
}

// Lets the main activity open the app's links, once, and says whether it changed the manifest.
export function apply_link_scheme(app_folder: string): boolean {
  const config = JSON.parse(readFileSync(join(app_folder, "capacitor.config.json"), "utf8")) as { appName?: string };
  if (!config.appName) return false;
  const scheme = link_scheme_of(config.appName);
  const manifest_file = join(app_folder, "android", "app", "src", "main", "AndroidManifest.xml");
  const manifest = readFileSync(manifest_file, "utf8");
  if (manifest.includes(`android:scheme="${scheme}"`)) return false;
  const activity = manifest.indexOf(".MainActivity");
  const end = activity === -1 ? -1 : manifest.indexOf("</activity>", activity);
  if (end === -1) return false;
  const line_start = manifest.lastIndexOf("\n", end) + 1;
  writeFileSync(manifest_file, manifest.slice(0, line_start) + link_intent_filter(scheme) + manifest.slice(line_start));
  return true;
}

// ── Command ──────────────────────────────────────────────────────────────────

// Runs one Capacitor command in the app's folder, failing loudly; tests swap it for a recorder.
export type RunCapacitor = (app_folder: string, args: string[]) => void;

const run_capacitor: RunCapacitor = (app_folder, args) => {
  const result = spawnSync("npx", ["cap", ...args], { cwd: app_folder, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cap ${args.join(" ")} failed`);
};

// Brings the app's Android project up to date and returns what it did, one line each.
export function prepare_android(app_folder: string, run: RunCapacitor = run_capacitor): string[] {
  if (!existsSync(join(app_folder, "capacitor.config.json"))) throw new Error(`no Android app: ${join(app_folder, "capacitor.config.json")} is missing`);
  const done: string[] = [];
  if (!existsSync(join(app_folder, "android"))) {
    run(app_folder, ["add", "android"]);
    done.push("Added the Android project from Capacitor's template");
  }
  if (apply_release_settings(app_folder)) done.push("Applied X-App's release settings");
  if (apply_network_security(app_folder)) done.push("Allowed plain http only to the phone itself");
  if (apply_link_scheme(app_folder)) done.push("Let the app open its links");
  done.push(`Drew ${write_app_icons(app_folder).length} icons`);
  run(app_folder, ["sync", "android"]);
  done.push("Synced the page and plugins into the Android project");
  return done;
}

if (import.meta.main) {
  try {
    for (const line of prepare_android(resolve(process.argv[2] ?? "."))) console.info(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
