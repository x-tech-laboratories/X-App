import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { key_plan, make_release_key, org_key_plan, plan_of_args, type RunProgram } from "../src/app_android_key.ts";

// ============================================================================
// Helpers
// ============================================================================

function app_folder(): string {
  const folder = mkdtempSync(join(tmpdir(), "android-key-"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "x-notes" }));
  return folder;
}

// Stands in for keytool and gh: keytool writes a keystore, and each call is kept with what it was handed.
function fake_programs(calls: { program: string; args: string[]; input: string }[]): RunProgram {
  return (program, args, input) => {
    calls.push({ program, args, input: input === undefined ? "" : input.toString() });
    if (program === "keytool") writeFileSync(args[args.indexOf("-keystore") + 1]!, "keystore bytes");
  };
}

// ============================================================================
// The release key
// ============================================================================

describe("x-app-android-key", () => {
  it("keeps the key under the app's name in the user's data folder unless given one", () => {
    const app = app_folder();

    expect(key_plan(app, undefined, "/home/me")).toEqual({ folder: "/home/me/.local/share/x-notes/signing", keystore: "/home/me/.local/share/x-notes/signing/x-notes-release.p12", password_file: "/home/me/.local/share/x-notes/signing/keystore-password.txt", alias: "x-notes" });
    expect(key_plan(app, "/keys").keystore).toBe("/keys/x-notes-release.p12");
  });

  it("makes the key with a password only its owner reads, and hands the secrets to gh on stdin", () => {
    const plan = key_plan(app_folder(), join(mkdtempSync(join(tmpdir(), "android-key-")), "signing"));
    const calls: { program: string; args: string[]; input: string }[] = [];

    make_release_key(plan, fake_programs(calls));

    expect(statSync(plan.password_file).mode & 0o777).toBe(0o600);
    expect(calls.map((call) => [call.program, ...call.args.slice(0, 3)])).toEqual([
      ["keytool", "-genkeypair", "-keystore", plan.keystore],
      ["gh", "secret", "set", "ANDROID_KEYSTORE_BASE64"],
      ["gh", "secret", "set", "ANDROID_KEYSTORE_PASSWORD"],
      ["gh", "secret", "set", "ANDROID_KEY_ALIAS"],
    ]);
    expect(calls[0]!.args).toContain(`-storepass:file`);
    expect(calls.flatMap((call) => call.args).join(" ")).not.toContain(readFileSync(plan.password_file, "utf8"));
    expect(calls[1]!.input).toBe(Buffer.from("keystore bytes").toString("base64"));
    expect(calls[2]!.input).toBe(readFileSync(plan.password_file, "utf8"));
    expect(calls[3]!.input).toBe("x-notes");
  });

  it("keeps an organization's key under its name and stores it as secrets every repository reads", () => {
    const plan = org_key_plan("x-labs", join(mkdtempSync(join(tmpdir(), "android-key-")), "signing"));
    const calls: { program: string; args: string[]; input: string }[] = [];

    make_release_key(plan, fake_programs(calls));

    expect(plan.keystore.endsWith("/x-labs-release.p12")).toBe(true);
    expect(calls.slice(1).map((call) => call.args)).toEqual(
      ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"].map((name) => ["secret", "set", name, "--org", "x-labs", "--visibility", "all"]),
    );
    expect(calls[3]!.input).toBe("x-labs");
  });

  it("reads --org or an app folder from the command line", () => {
    const app = app_folder();

    expect(plan_of_args(["--org", "x-labs", "/keys"])).toMatchObject({ org: "x-labs", alias: "x-labs", folder: "/keys" });
    expect(plan_of_args([app, "/keys"])).toMatchObject({ alias: "x-notes", folder: "/keys" });
    expect(plan_of_args([app]).org).toBeUndefined();
    expect(() => plan_of_args(["--org"])).toThrow("organization's name");
  });

  it("never replaces a key already made", () => {
    const plan = key_plan(app_folder(), mkdtempSync(join(tmpdir(), "android-key-")));
    writeFileSync(plan.keystore, "the app's key");
    const calls: { program: string; args: string[]; input: string }[] = [];

    expect(() => make_release_key(plan, fake_programs(calls))).toThrow("never replaced");
    expect(calls).toEqual([]);
    expect(existsSync(plan.password_file)).toBe(false);
  });
});
