#!/usr/bin/env node
// The `x-app-android [app folder]` command: an app's Android project, made and kept up to date from X-App, so no app
// keeps Capacitor's generated project by hand. It adds the project from Capacitor's template when the app has none,
// applies X-App's release settings (the version CI gives each build, and signing when the release key is present),
// lets the main activity open the app's links (such as a computer's code for a phone), adds the app's own daemon on the
// phone for an app that turns XLibsPhoneDaemon on in capacitor.config.json (phone_daemon), declares the widgets define_app
// names for the home screen, puts the app in the Share menu for text, draws the launcher icons from `resources/icon.svg`, and syncs the built page and plugins into it. Run it after the
// Android page is built, since Capacitor copies that page in.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Plugin } from "vite";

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

// ── The daemon on the phone ──────────────────────────────────────────────────

// What capacitor.config.json says under plugins.XLibsPhoneDaemon: whether the app runs its daemon on the phone, and the oldest X-Tech Node runtime it works with (its release's versionCode), X-App's own unless set.
export interface PhoneDaemonConfig {
  enabled?: boolean;
  minRuntimeVersion?: number;
  // The app's daemon entry, from the app's folder; src/daemon/main.ts unless set.
  entry?: string;
  // The app's own Java handlers for the daemon's bridge: classes implementing DaemonBridge.Handlers, by full name.
  handlers?: string[];
  // Android permissions the app's own code needs beyond the daemon's, by full name (android.permission.READ_SMS); its page may ask for these and no others.
  permissions?: string[];
  // The app's own manifest components, each one element as it goes in <application> (a <service>, <receiver> or <activity>).
  components?: string[];
}

export function phone_daemon_config(app_folder: string): PhoneDaemonConfig | null {
  const config = JSON.parse(readFileSync(join(app_folder, "capacitor.config.json"), "utf8")) as { plugins?: { XLibsPhoneDaemon?: PhoneDaemonConfig } };
  const daemon = config.plugins?.XLibsPhoneDaemon;
  return daemon?.enabled ? daemon : null;
}

export const runtime_package = "com.xtechlaboratories.noderuntime";

// What the daemon needs from Android: a foreground service started again at boot, its notification, a short wake lock while Node starts, installing the runtime package, and seeing it.
export const phone_daemon_permissions = [
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE",
  "android.permission.CHANGE_NETWORK_STATE",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.RECEIVE_BOOT_COMPLETED",
  "android.permission.WAKE_LOCK",
  "android.permission.REQUEST_INSTALL_PACKAGES",
  "android.permission.CHANGE_WIFI_MULTICAST_STATE",
];

// Exact alarms for the notices the daemon sets ahead: granted at install from Android 13 on, and on Android 12, where the other permission is unknown, by the older one.
const notice_alarm_permissions = [
  { name: "android.permission.USE_EXACT_ALARM", limit: "" },
  { name: "android.permission.SCHEDULE_EXACT_ALARM", limit: ' android:maxSdkVersion="32"' },
];

// Shows the notices set ahead; in the daemon's process, so one process alone writes the file they are kept in.
const notice_alarms_receiver = `        <receiver android:name="com.xtechlaboratories.xlibs.NoticeAlarms" android:exported="false" android:process=":daemon">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" />
            </intent-filter>
        </receiver>
`;

const min_runtime_meta = "com.xtechlaboratories.xlibs.NODE_RUNTIME_MIN_VERSION";
const bridge_handlers_meta = "com.xtechlaboratories.xlibs.BRIDGE_HANDLERS";
// The permissions the page may ask for, which PhonePermissions reads.
const app_permissions_meta = "com.xtechlaboratories.xlibs.APP_PERMISSIONS";

// Sets one meta-data entry in <application>, replacing the one there, or takes it out when the value is null.
function set_meta(manifest: string, name: string, value: string | null): string {
  const meta = value === null ? "" : `        <meta-data android:name="${name}" android:value="${value}" />\n`;
  const kept = new RegExp(`^[ \\t]*<meta-data android:name="${name.replaceAll(".", "\\.")}"[^>]*/>\\n`, "m");
  if (kept.test(manifest)) return manifest.replace(kept, meta);
  return meta ? manifest.replace(/^[ \t]*<\/application>/m, (found) => `${meta}${found}`) : manifest;
}

function phone_daemon_components(manifest: string): string {
  const boot = manifest.includes("com.xtechlaboratories.xlibs.PhoneServiceBoot") ? "" : `        <receiver android:name="com.xtechlaboratories.xlibs.PhoneServiceBoot" android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
`;
  return `        <!-- The app's daemon on the phone: Node from the X-Tech Node runtime, in a process of its own (X-App). -->
        <service android:name="com.xtechlaboratories.xlibs.DaemonService" android:exported="false" android:process=":daemon" android:foregroundServiceType="connectedDevice" />
${boot}`;
}

// Puts content between this block's markers before the anchor, replacing what the markers held, so a later run takes out what the config dropped.
function set_block(manifest: string, id: string, anchor: RegExp, indent: string, content: string): string {
  const open = `<!-- x-app:${id} -->`;
  const close = `<!-- /x-app:${id} -->`;
  const kept = new RegExp(`^[ \\t]*${open}\\n[\\s\\S]*?^[ \\t]*${close}\\n`, "m");
  const cleared = manifest.replace(kept, "");
  if (!content) return cleared;
  return cleared.replace(anchor, (found) => `${indent}${open}\n${content}${indent}${close}\n${found}`);
}

// What the notices set ahead need, in marked blocks, so an Android project made before gets them too; a permission the app declares itself is left to it.
function apply_notice_alarms(manifest: string): string {
  const before_application = /^[ \t]*<application\b/m;
  const cleared = set_block(manifest, "notice-alarm-permissions", before_application, "    ", "");
  const permissions = notice_alarm_permissions.filter(({ name }) => !cleared.includes(`android:name="${name}"`)).map(({ name, limit }) => `    <uses-permission android:name="${name}"${limit} />\n`).join("");
  return set_block(set_block(cleared, "notice-alarm-permissions", before_application, "    ", permissions), "notice-alarms", /^[ \t]*<\/application>/m, "        ", notice_alarms_receiver);
}

// The app's own permissions and components from its config, in marked blocks that each run writes afresh.
function apply_app_manifest_parts(manifest: string, config: PhoneDaemonConfig): string {
  const permissions = (config.permissions ?? []).filter((name) => !phone_daemon_permissions.includes(name) && !notice_alarm_permissions.some((permission) => permission.name === name)).map((name) => `    <uses-permission android:name="${name}" />\n`).join("");
  const components = (config.components ?? []).map((element) => `${element.trim().split("\n").map((line) => (line.trim() === "" ? "" : `        ${line}`)).join("\n")}\n`).join("");
  const with_permissions = set_block(manifest, "app-permissions", /^[ \t]*<application\b/m, "    ", permissions);
  return set_block(with_permissions, "app-components", /^[ \t]*<\/application>/m, "        ", components);
}

// Adds the daemon's permissions, the runtime package to the packages the app sees, its service and boot receiver, and the oldest runtime the app works with, each once; says whether it changed the manifest.
export function apply_phone_daemon_manifest(app_folder: string, config: PhoneDaemonConfig): boolean {
  const manifest_file = join(app_folder, "android", "app", "src", "main", "AndroidManifest.xml");
  let manifest = readFileSync(manifest_file, "utf8");
  const before = manifest;
  const missing = phone_daemon_permissions.filter((name) => !manifest.includes(`android:name="${name}"`));
  const queries = manifest.includes(`<package android:name="${runtime_package}"`) ? "" : `    <queries>\n        <package android:name="${runtime_package}" />\n    </queries>\n`;
  if (missing.length > 0 || queries) {
    const lines = missing.map((name) => `    <uses-permission android:name="${name}" />\n`).join("");
    const block = `    <!-- The app's daemon on the phone (X-App). -->\n${lines}${queries}`;
    manifest = manifest.replace(/^[ \t]*<application\b/m, (found) => `${block}${found}`);
  }
  if (!manifest.includes("com.xtechlaboratories.xlibs.DaemonService")) {
    const components = phone_daemon_components(manifest);
    manifest = manifest.replace(/^[ \t]*<\/application>/m, (found) => `${components}${found}`);
  }
  manifest = set_meta(manifest, min_runtime_meta, config.minRuntimeVersion ? String(config.minRuntimeVersion) : null);
  manifest = set_meta(manifest, bridge_handlers_meta, config.handlers?.length ? config.handlers.join(",") : null);
  manifest = set_meta(manifest, app_permissions_meta, config.permissions?.length ? config.permissions.join(",") : null);
  // After the app's own, whose block may still hold an exact-alarm permission that this run takes out of it.
  manifest = apply_app_manifest_parts(manifest, config);
  manifest = apply_notice_alarms(manifest);
  if (manifest === before) return false;
  writeFileSync(manifest_file, manifest);
  return true;
}

// Tells X-App's Android plugin to build the glue that starts Node, which needs the NDK, only for this app.
export function apply_phone_daemon_gradle(app_folder: string): boolean {
  const file = join(app_folder, "android", "gradle.properties");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (/^xAppPhoneDaemon=true$/m.test(text)) return false;
  writeFileSync(file, `${text.trimEnd()}\n\n# X-App builds the glue that starts the app's daemon on the phone.\nxAppPhoneDaemon=true\n`.trimStart());
  return true;
}

// Copies the app's own Java (bridge handlers) from src/java, and its Android resources (such as res/xml) from src/res, into the Android project; says whether any file changed.
export function apply_phone_daemon_java(app_folder: string): boolean {
  const java = copy_tree(join(app_folder, "src", "java"), join(app_folder, "android", "app", "src", "main", "java"), (name) => name.endsWith(".java"));
  const res = copy_tree(join(app_folder, "src", "res"), join(app_folder, "android", "app", "src", "main", "res"), () => true);
  return java || res;
}

function copy_tree(source: string, target: string, wanted: (name: string) => boolean): boolean {
  if (!existsSync(source)) return false;
  let changed = false;
  for (const name of readdirSync(source, { recursive: true, encoding: "utf8" })) {
    const from = join(source, name);
    if (!statSync(from).isFile() || !wanted(name)) continue;
    const to = join(target, name);
    const text = readFileSync(from, "utf8");
    if (existsSync(to) && readFileSync(to, "utf8") === text) continue;
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
    changed = true;
  }
  return changed;
}

// The daemon entry X-App ships: the built phone_daemon_entry beside this file.
export const default_daemon_entry = join(dirname(fileURLToPath(import.meta.url)), "phone_daemon_entry.js");

// The app's own daemon entry, when it has one: what the config names, or src/daemon/main.ts.
export function app_daemon_entry(app_folder: string, config: PhoneDaemonConfig): string | null {
  const entry = resolve(app_folder, config.entry ?? join("src", "daemon", "main.ts"));
  return existsSync(entry) ? entry : null;
}

// The app's daemon as one ES module with all it imports but Node's own, built with the app's Vite; dynamic imports stay lazy.
export async function bundle_app_daemon(app_folder: string, entry: string, out_dir = join(app_folder, "node_modules", ".cache", "x-app-daemon"), plugins: Plugin[] = []): Promise<string> {
  const { build } = await import("vite");
  await build({
    configFile: false,
    root: app_folder,
    logLevel: "warn",
    plugins,
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: entry,
      outDir: out_dir,
      emptyOutDir: true,
      target: "node24",
      minify: false,
      sourcemap: false,
      copyPublicDir: false,
      rolldownOptions: { output: { format: "es", entryFileNames: "main.mjs", codeSplitting: false } },
    },
  });
  return join(out_dir, "main.mjs");
}

// Copies the daemon entry into the app's assets as x-app-daemon/main.mjs, with a version file the service compares to decide when to copy it out again; says whether either changed.
export function apply_phone_daemon_entry(app_folder: string, entry_file = default_daemon_entry): boolean {
  const folder = join(app_folder, "android", "app", "src", "main", "assets", "x-app-daemon");
  const entry = readFileSync(entry_file);
  const version = `${createHash("sha256").update(entry).digest("hex").slice(0, 16)}\n`;
  const version_file = join(folder, "version");
  if (existsSync(version_file) && readFileSync(version_file, "utf8") === version) return false;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "main.mjs"), entry);
  writeFileSync(version_file, version);
  return true;
}

export function apply_phone_daemon(app_folder: string, entry_file = default_daemon_entry): boolean {
  const config = phone_daemon_config(app_folder);
  if (!config) return false;
  const manifest = apply_phone_daemon_manifest(app_folder, config);
  const gradle = apply_phone_daemon_gradle(app_folder);
  const entry = apply_phone_daemon_entry(app_folder, entry_file);
  const java = apply_phone_daemon_java(app_folder);
  return manifest || gradle || entry || java;
}

// ── Home-screen widgets ──────────────────────────────────────────────────────

// What Android's project needs of a widget define_app names (WidgetSpec in app/widgets, which this build does not reach).
export interface HomeWidgetSpec {
  id: string;
  name: string;
  sizes: readonly string[];
  places: readonly string[];
}

const widget_package = "com.xtechlaboratories.xlibs.widgets";

// The launcher's cells a widget first takes, which the user may resize.
export const widget_cells: Readonly<Record<string, { width: number; height: number }>> = {
  small: { width: 3, height: 1 },
  medium: { width: 3, height: 2 },
  tall: { width: 3, height: 4 },
  fill: { width: 4, height: 5 },
};

// Android's rule for the room so many cells take on a phone, in dp, which versions before 12 read in place of cells.
const cells_dp = (cells: number): number => 70 * cells - 30;

const escape_xml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

// Android tells widgets apart by their class, so each has one that only names its id.
const widget_class = (id: string): string => `Widget_${id}`;

function write_changed(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return true;
}

// Declares each widget the app offers on the home screen, drawn by HomeWidget, and takes out those it dropped; says whether anything changed.
export function apply_home_widgets(app_folder: string, offered: readonly HomeWidgetSpec[]): boolean {
  const widgets = offered.filter((widget) => widget.places.includes("home_screen"));
  const main = join(app_folder, "android", "app", "src", "main");
  const manifest_file = join(main, "AndroidManifest.xml");
  const receivers = widgets.map(({ id, name }) => `        <receiver android:name="${widget_package}.${widget_class(id)}" android:exported="false" android:label="${escape_xml(name)}">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/x_app_widget_${id}" />
        </receiver>
`).join("");
  const shared = `        <service android:name="com.xtechlaboratories.xlibs.HomeWidgetRows" android:exported="false" android:permission="android.permission.BIND_REMOTEVIEWS" />
        <activity android:name="com.xtechlaboratories.xlibs.HomeWidgetTap" android:exported="false" android:theme="@android:style/Theme.NoDisplay" android:taskAffinity="" android:excludeFromRecents="true" />
`;
  const manifest = set_block(readFileSync(manifest_file, "utf8"), "home-widgets", /^[ \t]*<\/application>/m, "        ", widgets.length > 0 ? `${receivers}${shared}` : "");
  let changed = write_changed(manifest_file, manifest);
  for (const { id, sizes } of widgets) {
    const { width, height } = widget_cells[sizes[0]!];
    const info = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:initialLayout="@layout/x_app_widget"
    android:minWidth="${cells_dp(width)}dp"
    android:minHeight="${cells_dp(height)}dp"
    android:minResizeWidth="${cells_dp(2)}dp"
    android:minResizeHeight="${cells_dp(1)}dp"
    android:targetCellWidth="${width}"
    android:targetCellHeight="${height}"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
`;
    const java = `package ${widget_package};\n\npublic final class ${widget_class(id)} extends com.xtechlaboratories.xlibs.HomeWidget {\n    public ${widget_class(id)}() {\n        super("${id}");\n    }\n}\n`;
    changed = write_changed(join(main, "res", "xml", `x_app_widget_${id}.xml`), info) || changed;
    changed = write_changed(join(main, "java", ...widget_package.split("."), `${widget_class(id)}.java`), java) || changed;
  }
  return changed;
}

// The widgets the app's own src/app.ts names, read by running it with the app's Vite; none for an app without that file.
export async function widgets_of_app(app_folder: string): Promise<readonly HomeWidgetSpec[]> {
  if (!existsSync(join(app_folder, "src", "app.ts"))) return [];
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport<{ app?: { widgets?: readonly HomeWidgetSpec[] } }>("./src/app.ts", { root: app_folder, configFile: false, logLevel: "warn" });
  return module.app?.widgets ?? [];
}

// ── Shared text ──────────────────────────────────────────────────────────────

// Puts the app in Android's Share menu for text, which SharedText opens it with through this link, or takes it out when there is none; says whether that changed the manifest.
export function apply_shared_text(app_folder: string, link: string | null): boolean {
  const manifest_file = join(app_folder, "android", "app", "src", "main", "AndroidManifest.xml");
  const activity = `        <activity android:name="com.xtechlaboratories.xlibs.SharedText" android:exported="true" android:theme="@android:style/Theme.NoDisplay" android:taskAffinity="" android:excludeFromRecents="true">
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
            <meta-data android:name="com.xtechlaboratories.xlibs.SHARED_TEXT_LINK" android:value="${escape_xml(link ?? "")}" />
        </activity>
`;
  return write_changed(manifest_file, set_block(readFileSync(manifest_file, "utf8"), "shared-text", /^[ \t]*<\/application>/m, "        ", link === null ? "" : activity));
}

// ── Command ──────────────────────────────────────────────────────────────────

// Runs one Capacitor command in the app's folder, failing loudly; tests swap it for a recorder.
export type RunCapacitor = (app_folder: string, args: string[]) => void;

export const run_capacitor: RunCapacitor = (app_folder, args) => {
  const result = spawnSync("npx", ["cap", ...args], { cwd: app_folder, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cap ${args.join(" ")} failed`);
};

// Brings the app's Android project up to date and returns what it did, one line each.
export function prepare_android(app_folder: string, run: RunCapacitor = run_capacitor, daemon_entry = default_daemon_entry, widgets: readonly HomeWidgetSpec[] = [], shared_text: string | null = null): string[] {
  if (!existsSync(join(app_folder, "capacitor.config.json"))) throw new Error(`no Android app: ${join(app_folder, "capacitor.config.json")} is missing`);
  const done: string[] = [];
  if (!existsSync(join(app_folder, "android"))) {
    run(app_folder, ["add", "android"]);
    done.push("Added the Android project from Capacitor's template");
  }
  if (apply_release_settings(app_folder)) done.push("Applied X-App's release settings");
  if (apply_network_security(app_folder)) done.push("Allowed plain http only to the phone itself");
  if (apply_link_scheme(app_folder)) done.push("Let the app open its links");
  if (apply_phone_daemon(app_folder, daemon_entry)) done.push("Added the app's daemon on the phone");
  if (apply_home_widgets(app_folder, widgets)) done.push("Declared the app's home-screen widgets");
  if (apply_shared_text(app_folder, shared_text)) done.push("Set what Android's Share menu gives the app");
  done.push(`Drew ${write_app_icons(app_folder).length} icons`);
  run(app_folder, ["sync", "android"]);
  done.push("Synced the page and plugins into the Android project");
  return done;
}

// The app's own daemon bundled, for an app that runs its daemon on the phone and has one; X-App's test entry otherwise.
export async function daemon_entry_of(app_folder: string, bundle = bundle_app_daemon): Promise<string> {
  const config = existsSync(join(app_folder, "capacitor.config.json")) ? phone_daemon_config(app_folder) : null;
  const entry = config ? app_daemon_entry(app_folder, config) : null;
  return entry ? bundle(app_folder, entry) : default_daemon_entry;
}

if (import.meta.main) {
  try {
    const app_folder = resolve(process.argv[2] ?? ".");
    for (const line of prepare_android(app_folder, run_capacitor, await daemon_entry_of(app_folder), await widgets_of_app(app_folder))) console.info(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
