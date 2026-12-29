// Helpers for storing shrunk pictures in X-App's synced_files and resolving stored hashes (or legacy data URLs) to
// displayable image URLs on any host.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useState } from "react";
import { is_file_name } from "../../sync_files.ts";
import { data_watch, page } from "./page.ts";

// ── Store ────────────────────────────────────────────────────────────────────

function base64_to_bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function is_synced_hash(value: string): boolean {
  return is_file_name(value as unknown);
}

// Stores a data URL in synced_files when the host supports it, returning the SHA-256 name or falling back to the data URL.
export async function store_picture(value: string): Promise<string> {
  if (!value || is_synced_hash(value)) return value;
  const put = page().put_file;
  if (!put) return value;
  const match = value.match(/^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return value;
  return put(base64_to_bytes(match[1]!));
}

// ── Resolve ──────────────────────────────────────────────────────────────────

// Resolves a synced file hash to its host URL, or returns a legacy data URL unchanged.
export async function resolve_picture(value: string | undefined): Promise<string> {
  if (!value) return "";
  if (!is_synced_hash(value)) return value;
  const file_src = page().file_src;
  return file_src ? file_src(value) : "";
}

// Resolves a picture value for React views, re-checking when sync brings new files.
export function use_picture_src(value: string | undefined): string {
  const [resolved, set_resolved] = useState<{ key: string; url: string }>({ key: "", url: "" });

  useEffect(() => {
    if (!value || !is_synced_hash(value)) return;
    let active = true;
    const load = () => {
      void resolve_picture(value).then((url) => {
        if (active) set_resolved({ key: value, url });
      });
    };
    load();
    return data_watch.subscribe(() => load());
  }, [value]);

  if (!value) return "";
  if (!is_synced_hash(value)) return value;
  return resolved.key === value ? resolved.url : "";
}
