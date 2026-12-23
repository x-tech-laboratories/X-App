// What the About section shows: the app's name and version and the build's stamp, as its daemon or server answers
// get_about, and the page's own stamp, which its build put in as __X_APP_PAGE_BUILD__.

import type { BuildStamp } from "../build_stamp.ts";

export type { BuildStamp } from "../build_stamp.ts";

export interface About extends BuildStamp {
  name: string;
  version: string;
}

declare const __X_APP_PAGE_BUILD__: BuildStamp | undefined;

export const unknown_stamp: BuildStamp = { commit: null, dirty: false, build: null, x_app_version: null, license: null, repository: null };

// The stamp the page's own build put in; null for a page no X-App build stamped, such as in a test.
export function page_build_stamp(): BuildStamp | null {
  return typeof __X_APP_PAGE_BUILD__ === "undefined" ? null : __X_APP_PAGE_BUILD__;
}

export const unknown_text = "Unknown";

// A commit as shown: its first seven characters, marked when the tree had changes beyond it.
export function short_commit(stamp: Pick<BuildStamp, "commit" | "dirty">): string {
  return stamp.commit === null ? unknown_text : `${stamp.commit.slice(0, 7)}${stamp.dirty ? " with changes" : ""}`;
}

// The one line to copy, such as "X-Tasks 1.1.0 (build 70, commit abc1234), X-App 0.224.12".
export function about_line(about: About): string {
  return `${about.name} ${about.version} (build ${about.build ?? unknown_text}, commit ${short_commit(about)}), X-App ${about.x_app_version ?? unknown_text}`;
}
