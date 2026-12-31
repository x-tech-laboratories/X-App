import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { apply_phone_daemon, daemon_entry_of, default_daemon_entry, phone_daemon_permissions, runtime_package } from "../src/app_android.ts";

const stock_manifest = '<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n\n    <application\n        android:allowBackup="true">\n        <activity android:name=".MainActivity" />\n    </application>\n\n    <uses-permission android:name="android.permission.INTERNET" />\n</manifest>\n';

// An app's folder with Capacitor's project laid down, its config naming the daemon or not.
function android_app(daemon?: Record<string, unknown>, manifest = stock_manifest): { app: string; entry: string } {
  const app = mkdtempSync(join(tmpdir(), "android-daemon-"));
  writeFileSync(join(app, "capacitor.config.json"), JSON.stringify({ appId: "com.xtechlaboratories.xcontrol", appName: "X-Control", ...(daemon ? { plugins: { XLibsPhoneDaemon: daemon } } : {}) }));
  mkdirSync(join(app, "android", "app", "src", "main"), { recursive: true });
  writeFileSync(join(app, "android", "app", "src", "main", "AndroidManifest.xml"), manifest);
  writeFileSync(join(app, "android", "gradle.properties"), "android.useAndroidX=true\n");
  const entry = join(app, "entry.js");
  writeFileSync(entry, "console.log('daemon');\n");
  return { app, entry };
}

const manifest_of = (app: string) => readFileSync(join(app, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");

test("an app that does not turn the daemon on gets nothing", () => {
  const { app, entry } = android_app();
  expect(apply_phone_daemon(app, entry)).toBe(false);
  expect(manifest_of(app)).toBe(stock_manifest);
});

test("an app that turns it on gets the service in its own process, the boot receiver, permissions, the runtime's package, the glue and the entry", () => {
  const { app, entry } = android_app({ enabled: true });

  expect(apply_phone_daemon(app, entry)).toBe(true);

  const manifest = manifest_of(app);
  expect(manifest).toContain('<service android:name="com.xtechlaboratories.xlibs.DaemonService" android:exported="false" android:process=":daemon" android:foregroundServiceType="connectedDevice" />');
  expect(manifest).toContain('<receiver android:name="com.xtechlaboratories.xlibs.PhoneServiceBoot" android:exported="false">');
  for (const permission of phone_daemon_permissions) expect(manifest).toContain(`<uses-permission android:name="${permission}" />`);
  expect(manifest).toContain(`<queries>\n        <package android:name="${runtime_package}" />\n    </queries>\n`);
  // Inside the application, before it closes.
  expect(manifest.indexOf("DaemonService")).toBeGreaterThan(manifest.indexOf("<application"));
  expect(manifest.indexOf("DaemonService")).toBeLessThan(manifest.indexOf("</application>"));
  expect(manifest).not.toContain("NODE_RUNTIME_MIN_VERSION");
  expect(readFileSync(join(app, "android", "gradle.properties"), "utf8")).toMatch(/^android\.useAndroidX=true\n[\s\S]*^xAppPhoneDaemon=true$/m);
  const assets = join(app, "android", "app", "src", "main", "assets", "x-app-daemon");
  expect(readFileSync(join(assets, "main.mjs"), "utf8")).toBe("console.log('daemon');\n");
  expect(readFileSync(join(assets, "version"), "utf8")).toMatch(/^[0-9a-f]{16}\n$/);
});

test("a second run changes nothing, and a new entry is copied with a new version", () => {
  const { app, entry } = android_app({ enabled: true });
  apply_phone_daemon(app, entry);
  const first = manifest_of(app);
  const version = join(app, "android", "app", "src", "main", "assets", "x-app-daemon", "version");
  const first_version = readFileSync(version, "utf8");

  expect(apply_phone_daemon(app, entry)).toBe(false);
  expect(manifest_of(app)).toBe(first);
  expect(readFileSync(join(app, "android", "gradle.properties"), "utf8").split("xAppPhoneDaemon=true")).toHaveLength(2);

  writeFileSync(entry, "console.log('newer');\n");
  expect(apply_phone_daemon(app, entry)).toBe(true);
  expect(readFileSync(version, "utf8")).not.toBe(first_version);
});

test("the oldest runtime the app works with goes in its manifest, and follows the config when it changes", () => {
  const { app, entry } = android_app({ enabled: true, minRuntimeVersion: 20 });
  apply_phone_daemon(app, entry);
  expect(manifest_of(app)).toContain('<meta-data android:name="com.xtechlaboratories.xlibs.NODE_RUNTIME_MIN_VERSION" android:value="20" />');

  writeFileSync(join(app, "capacitor.config.json"), JSON.stringify({ appName: "X-Control", plugins: { XLibsPhoneDaemon: { enabled: true, minRuntimeVersion: 31 } } }));
  apply_phone_daemon(app, entry);
  const manifest = manifest_of(app);
  expect(manifest).toContain('android:value="31"');
  expect(manifest).not.toContain('android:value="20"');
});

test("a receiver and permissions the app already declares, such as for phone_service, are not added twice", () => {
  const own = stock_manifest
    .replace("    </application>", '        <receiver android:name="com.xtechlaboratories.xlibs.PhoneServiceBoot" android:exported="false" />\n    </application>')
    .replace('<uses-permission android:name="android.permission.INTERNET" />', '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.WAKE_LOCK" />');
  const { app, entry } = android_app({ enabled: true }, own);

  apply_phone_daemon(app, entry);

  const manifest = manifest_of(app);
  expect(manifest.split("PhoneServiceBoot")).toHaveLength(2);
  expect(manifest.split("android.permission.WAKE_LOCK")).toHaveLength(2);
});

test("x-app-android bundles the app's own daemon when it has one, and ships X-App's test entry otherwise", async () => {
  const bundled: string[] = [];
  const bundle = async (_folder: string, entry: string): Promise<string> => (bundled.push(entry), "/built/main.mjs");
  const { app } = android_app({ enabled: true });
  expect(await daemon_entry_of(app, bundle)).toBe(default_daemon_entry);
  mkdirSync(join(app, "src", "daemon"), { recursive: true });
  writeFileSync(join(app, "src", "daemon", "main.ts"), "");
  expect(await daemon_entry_of(app, bundle)).toBe("/built/main.mjs");
  expect(bundled).toEqual([join(app, "src", "daemon", "main.ts")]);
  // An app that does not run its daemon on the phone gets nothing bundled.
  const { app: other } = android_app();
  mkdirSync(join(other, "src", "daemon"), { recursive: true });
  writeFileSync(join(other, "src", "daemon", "main.ts"), "");
  expect(await daemon_entry_of(other, bundle)).toBe(default_daemon_entry);
  expect(bundled).toHaveLength(1);
});

test("x-app-android names the app's bridge handlers in the manifest and copies its Java from src/java", () => {
  const { app, entry } = android_app({ enabled: true, handlers: ["com.example.app.Handlers"] });
  mkdirSync(join(app, "src", "java", "com", "example", "app"), { recursive: true });
  writeFileSync(join(app, "src", "java", "com", "example", "app", "Handlers.java"), "package com.example.app;\n");
  expect(apply_phone_daemon(app, entry)).toBe(true);
  const manifest = readFileSync(join(app, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
  expect(manifest).toContain('<meta-data android:name="com.xtechlaboratories.xlibs.BRIDGE_HANDLERS" android:value="com.example.app.Handlers" />');
  expect(manifest).toContain('android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE"');
  expect(readFileSync(join(app, "android", "app", "src", "main", "java", "com", "example", "app", "Handlers.java"), "utf8")).toBe("package com.example.app;\n");
  expect(apply_phone_daemon(app, entry)).toBe(false);
});

test("x-app-android adds the app's own permissions, components and resources, and takes out what the config drops", () => {
  const service = '<service android:name=".Listener" android:exported="false" android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">\n    <intent-filter>\n        <action android:name="android.service.notification.NotificationListenerService" />\n    </intent-filter>\n</service>';
  const { app, entry } = android_app({ enabled: true, permissions: ["android.permission.ACCESS_NETWORK_STATE", "android.permission.WAKE_LOCK"], components: [service] });
  mkdirSync(join(app, "src", "res", "xml"), { recursive: true });
  writeFileSync(join(app, "src", "res", "xml", "device_admin.xml"), "<device-admin />\n");
  expect(apply_phone_daemon(app, entry)).toBe(true);
  const manifest = manifest_of(app);
  expect(manifest).toContain('    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />');
  expect(manifest.split('android:name="android.permission.WAKE_LOCK"').length).toBe(2);
  // Named for the page to ask for, the one the daemon needs anyway included.
  expect(manifest).toContain('<meta-data android:name="com.xtechlaboratories.xlibs.APP_PERMISSIONS" android:value="android.permission.ACCESS_NETWORK_STATE,android.permission.WAKE_LOCK" />');
  expect(manifest).toContain('        <service android:name=".Listener"');
  expect(manifest).toContain('                <action android:name="android.service.notification.NotificationListenerService" />');
  expect(manifest.indexOf("x-app:app-components")).toBeLessThan(manifest.indexOf("</application>"));
  expect(manifest.indexOf("x-app:app-permissions")).toBeLessThan(manifest.indexOf("<application"));
  expect(readFileSync(join(app, "android", "app", "src", "main", "res", "xml", "device_admin.xml"), "utf8")).toBe("<device-admin />\n");
  expect(apply_phone_daemon(app, entry)).toBe(false);
  writeFileSync(join(app, "capacitor.config.json"), JSON.stringify({ appId: "com.xtechlaboratories.xcontrol", appName: "X-Control", plugins: { XLibsPhoneDaemon: { enabled: true } } }));
  expect(apply_phone_daemon(app, entry)).toBe(true);
  expect(manifest_of(app)).not.toContain("ACCESS_NETWORK_STATE");
  expect(manifest_of(app)).not.toContain("APP_PERMISSIONS");
  expect(manifest_of(app)).not.toContain(".Listener");
  expect(manifest_of(app)).not.toContain("x-app:app-");
});

test("the notices set ahead get their receiver and exact alarms, in an Android project made before them too", () => {
  const exact = '<uses-permission android:name="android.permission.USE_EXACT_ALARM" />';
  const { app, entry } = android_app({ enabled: true });
  apply_phone_daemon(app, entry);
  const manifest = manifest_of(app);
  expect(manifest).toContain('<receiver android:name="com.xtechlaboratories.xlibs.NoticeAlarms" android:exported="false" android:process=":daemon">');
  expect(manifest).toContain(exact);
  expect(manifest).toContain('<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" android:maxSdkVersion="32" />');

  const file = join(app, "android", "app", "src", "main", "AndroidManifest.xml");
  const earlier = manifest.replace(/^ *<!-- x-app:notice-alarm[\s\S]*?<!-- \/x-app:notice-alarm[^\n]*\n/gm, "");
  expect(earlier).not.toContain("NoticeAlarms");
  writeFileSync(file, earlier);
  expect(apply_phone_daemon(app, entry)).toBe(true);
  expect(manifest_of(app)).toBe(manifest);

  // An earlier version wrote them among the app's own when its config lists them; one run puts that right.
  const permissions = ["android.permission.USE_EXACT_ALARM", "android.permission.SCHEDULE_EXACT_ALARM"];
  const { app: listed, entry: listed_entry } = android_app({ enabled: true, permissions });
  const own_block = `    <!-- x-app:app-permissions -->\n${permissions.map((name) => `    <uses-permission android:name="${name}" />\n`).join("")}    <!-- /x-app:app-permissions -->\n`;
  writeFileSync(join(listed, "android", "app", "src", "main", "AndroidManifest.xml"), earlier.replace("    <application", `${own_block}    <application`));
  apply_phone_daemon(listed, listed_entry);
  const healed = manifest_of(listed);
  for (const name of permissions) expect(healed.split(`"${name}"`)).toHaveLength(2);
  expect(healed).toContain('SCHEDULE_EXACT_ALARM" android:maxSdkVersion="32" />');
  expect(apply_phone_daemon(listed, listed_entry)).toBe(false);

  // One the app declares itself is not added a second time.
  const { app: own, entry: own_entry } = android_app({ enabled: true }, stock_manifest.replace("    <application", `    ${exact}\n    <application`));
  apply_phone_daemon(own, own_entry);
  expect(manifest_of(own).split("USE_EXACT_ALARM")).toHaveLength(2);
});
