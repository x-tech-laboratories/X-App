// The Vite plugin every X-app build runs: it reads the build's stamp once (build_stamp.ts) and writes it beside the
// build as build.json, for the daemon or server to read at start, and into the page as __X_APP_PAGE_BUILD__.

import type { Plugin } from "vite";

import { build_stamp_file, stamp_from, type BuildStamp } from "../build_stamp.ts";

export function build_stamp_plugin(app_root: string = process.cwd()): Plugin {
  let stamp: BuildStamp | null = null;
  const stamped = (): BuildStamp => (stamp ??= stamp_from(process.env, app_root));
  return {
    name: "x-app-build-stamp",
    config: () => ({ define: { __X_APP_PAGE_BUILD__: JSON.stringify(stamped()) } }),
    generateBundle() {
      this.emitFile({ type: "asset", fileName: build_stamp_file, source: `${JSON.stringify(stamped(), null, 2)}\n` });
    },
  };
}
