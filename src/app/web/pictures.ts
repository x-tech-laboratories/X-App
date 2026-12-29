// Helpers for storing shrunk pictures in X-App's synced_files and resolving stored hashes (or legacy data URLs) to
// displayable image URLs on any host.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createElement, useEffect, useState, type ReactNode } from "react";
import { is_file_name } from "../../sync_files.ts";
import { shrink_picture } from "../../web/pictures.ts";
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

// ── Pairs & View ─────────────────────────────────────────────────────────────

export interface PicturePairOptions {
  full_side?: number;
  full_quality?: number;
  thumbnail_side?: number;
  thumbnail_quality?: number;
}

// Shrinks a file into a full-size picture and a thumbnail, storing both in synced_files when supported.
export async function store_picture_pair(file: File | Blob, options: PicturePairOptions = {}): Promise<{ picture: string; thumbnail: string }> {
  const [raw_picture, raw_thumbnail] = await Promise.all([
    shrink_picture(file, { largest_side: options.full_side ?? 2000, quality: options.full_quality ?? 0.85 }),
    shrink_picture(file, { largest_side: options.thumbnail_side ?? 400, quality: options.thumbnail_quality ?? 0.8 }),
  ]);
  const [picture, thumbnail] = await Promise.all([store_picture(raw_picture), store_picture(raw_thumbnail)]);
  return { picture, thumbnail };
}

export interface SyncedImageProps {
  value: string | undefined;
  alt: string;
  className?: string;
  fallback?: ReactNode;
}

// An image backed by a synced_files hash or data URL, showing a loading fallback while the host resolves it.
export function SyncedImage({ value, alt, className, fallback }: SyncedImageProps) {
  const src = use_picture_src(value);
  if (src) return createElement("img", { src, alt, ...(className ? { className } : {}) });
  return fallback !== undefined ? fallback : createElement("p", { className: "muted" }, "Loading…");
}
