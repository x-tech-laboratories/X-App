#!/usr/bin/env node
// The `x-app-android-key [app folder] [key folder]` and `x-app-android-key --org <org> [key folder]` commands: an
// Android release key, made once and stored as the secrets X-App's `app-android` action signs with, without ever
// printing it. With --org the key is the organization's, one for every app, stored as organization secrets every
// repository reads; a repository's own secrets of the same names still win. The key lives in ~/.local/share/<name>/signing
// unless a folder is given, and is never replaced, since Android installs an update only when it carries the same key.
// Run it where keytool is (the app's Android shell), with gh signed in.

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
  // The organization whose secrets hold the key; the current repository's when absent.
  org?: string;
}

// Where a key named after `name` goes: the user's data folder, unless a folder is given.
function plan_for(name: string, folder: string | undefined, home: string): KeyPlan {
  const signing = folder ?? join(home, ".local", "share", name, "signing");
  return { folder: signing, keystore: join(signing, `${name}-release.p12`), password_file: join(signing, "keystore-password.txt"), alias: name };
}

// Where the app's key goes: named after its package.
export function key_plan(app_folder: string, folder?: string, home = homedir()): KeyPlan {
  const { name } = JSON.parse(readFileSync(join(app_folder, "package.json"), "utf8")) as { name: string };
  return plan_for(name, folder, home);
}

// Where an organization's key goes: named after the organization, its secrets the organization's.
export function org_key_plan(org: string, folder?: string, home = homedir()): KeyPlan {
  return { ...plan_for(org, folder, home), org };
}

// Where gh stores a secret: the organization's, read by every repository, or the current repository's.
function secret_args(plan: KeyPlan, name: string): string[] {
  return plan.org ? ["secret", "set", name, "--org", plan.org, "--visibility", "all"] : ["secret", "set", name];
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
  run("gh", secret_args(plan, "ANDROID_KEYSTORE_BASE64"), readFileSync(plan.keystore).toString("base64"));
  run("gh", secret_args(plan, "ANDROID_KEYSTORE_PASSWORD"), readFileSync(plan.password_file));
  run("gh", secret_args(plan, "ANDROID_KEY_ALIAS"), plan.alias);
}

// The plan the command line asks for: `--org <org> [folder]`, or `[app folder] [folder]`.
export function plan_of_args(args: readonly string[]): KeyPlan {
  if (args[0] === "--org") {
    if (!args[1]) throw new Error("--org needs the organization's name");
    return org_key_plan(args[1], args[2]);
  }
  return key_plan(resolve(args[0] ?? "."), args[1]);
}

if (import.meta.main) {
  try {
    const plan = plan_of_args(process.argv.slice(2));
    make_release_key(plan);
    console.info(`Saved the key in ${plan.folder} and uploaded it to GitHub.`);
    console.info("Back up both files in that folder; losing them means no later build can install over this app.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
