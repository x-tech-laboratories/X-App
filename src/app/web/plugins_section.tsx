// Settings' Plugins section in the running app: X-App's plugins table over the host's plugin_installs table, which adds and
// removes plugins, loading the page again once they changed.

import { useEffect } from "react";

import { PluginsPage, type PluginsPageProps } from "../../web/react/plugins.tsx";
import { plugin_installs_table_name, plugins_changed_event, type PluginInstallMethods } from "../plugin_installs_table.ts";
import { page } from "./page.ts";
import type { PageSettingsProps } from "./settings_page.tsx";

export const plugins_section_id = "plugins";

// A zip's bytes as base64, a piece at a time so a large one does not overflow the call's arguments.
function base64_of(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

// Add plugin… and Remove show where the host answers them, and the page loads again once a host's plugins changed,
// whether here or on another device.
export function PluginsSection({ plugins, settings }: { plugins: PluginsPageProps<any>; settings: PageSettingsProps }) {
  const installs = page().tables?.[plugin_installs_table_name] as unknown as Partial<PluginInstallMethods> | undefined;
  useEffect(() => page().on_event?.(plugins_changed_event, () => window.location.reload()), []);
  // This page loads again by itself too, since its event stream may be between two connections as the change is told; the
  // address names this section first, so the page comes back to it whichever reload is first.
  const then_reload = (work: () => Promise<unknown>): Promise<void> => {
    history.replaceState(history.state, "", `#/settings/${plugins_section_id}`);
    return work().then(() => window.location.reload());
  };
  const on_add = plugins.on_add ?? (installs?.add_plugin_file && installs.add_plugin_from_url
    ? { file: (bytes: Uint8Array, name: string) => then_reload(() => installs.add_plugin_file!(name, base64_of(bytes))), url: (url: string) => then_reload(() => installs.add_plugin_from_url!(url)) }
    : undefined);
  const on_remove = plugins.on_remove ?? (installs?.remove_added_plugin ? (status: { manifest: { id: string } }) => then_reload(() => installs.remove_added_plugin!(status.manifest.id)) : undefined);
  // A plugin's own controls take the app's settings, as a settings section's do, unless the app gives their props.
  const panel = plugins.panel && { ...plugins.panel, props: plugins.panel.props ?? settings };
  return <PluginsPage {...plugins} {...(on_add ? { on_add } : {})} {...(on_remove ? { on_remove } : {})} {...(panel ? { panel } : {})} />;
}
