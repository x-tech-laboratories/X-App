#!/usr/bin/env node
// The `x-app-android-key [app folder]` command: an app's Android release key, made once and stored as the repository's
// secrets that X-App's `app-android` action signs with, without ever printing it. The key lives in
// ~/.local/share/<app>/signing, named after the app's package, and is never replaced, since Android installs an update
// only when it carries the same key. Run it inside the app's Android shell, which has keytool, with gh signed in.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// ── Key ──────────────────────────────────────────────────────────────────────

// Runs one program with what it reads on stdin, failing in its words but never printing what was passed.
export type RunProgram = (program: string, args: string[], input?: Buffer | string) => void;

const run_program: RunProgram = (program, args, input) => {
  const result: SpawnSyncReturns<Buffer> = spawnSync(program, args, { input, stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"] });
  if (result.error) throw new Error(`${program} could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${program} ${args[0] ?? ""} failed`);
};

export interface KeyPlan {
  folder: string;
  keystore: string;
  password_file: string;
  alias: string;
}

// Where the app's key goes: its package's name in the user's data folder, unless a folder is given.
export function key_plan(app_folder: string, folder?: string, home = homedir()): KeyPlan {
  const { name } = JSON.parse(readFileSync(join(app_folder, "package.json"), "utf8")) as { name: string };
  const signing = folder ?? join(home, ".local", "share", name, "signing");
  return { folder: signing, keystore: join(signing, `${name}-release.p12`), password_file: join(signing, "keystore-password.txt"), alias: name };
}

// Makes the key with one random password for the keystore and the key, then sets the three secrets with gh; refuses a
// key already there, which is the app's for good.
export function make_release_key(plan: KeyPlan, run: RunProgram = run_program): void {
  if (existsSync(plan.keystore)) throw new Error(`${plan.keystore} already exists; it is the app's permanent key, so it is never replaced`);
  mkdirSync(plan.folder, { recursive: true, mode: 0o700 });
  writeFileSync(plan.password_file, randomBytes(32).toString("base64"), { mode: 0o600 });
  run("keytool", [
    "-genkeypair", "-keystore", plan.keystore, "-storetype", "PKCS12", "-alias", plan.alias,
    "-keyalg", "RSA", "-keysize", "4096", "-validity", "36500",
    "-dname", "CN=X-Tech Laboratories, O=X-Tech Laboratories",
    "-storepass:file", plan.password_file, "-keypass:file", plan.password_file,
  ]);
  run("gh", ["secret", "set", "ANDROID_KEYSTORE_BASE64"], readFileSync(plan.keystore).toString("base64"));
  run("gh", ["secret", "set", "ANDROID_KEYSTORE_PASSWORD"], readFileSync(plan.password_file));
  run("gh", ["secret", "set", "ANDROID_KEY_ALIAS"], plan.alias);
}

if (import.meta.main) {
  try {
    const plan = key_plan(resolve(process.argv[2] ?? "."), process.argv[3]);
    make_release_key(plan);
    console.info(`Saved the key in ${plan.folder} and uploaded it to GitHub.`);
    console.info("Back up both files in that folder; losing them means no later build can install over this app.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
