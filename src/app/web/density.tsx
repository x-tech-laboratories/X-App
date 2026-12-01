// How tall the rows of lists and tables are: Halon's compact, normal or comfortable density, chosen under Settings →
// General → Appearance and kept on this device, since a phone and a large screen want different ones. The page sets it
// as the root's data-density before it draws.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useState } from "react";

import { Segmented } from "../../web/react/controls.tsx";
import { SettingRow } from "../../web/react/layout.tsx";

// ── Density ──────────────────────────────────────────────────────────────────

export type Density = "compact" | "normal" | "comfortable";

const densities: readonly Density[] = ["compact", "normal", "comfortable"];

const density_key = (app_id: string): string => `${app_id}-density`;

// The density this device keeps, normal when none is kept or the page's storage cannot be read.
export function read_density(app_id: string, storage: Pick<Storage, "getItem"> | null = safe_storage()): Density {
  const kept = storage?.getItem(density_key(app_id));
  return densities.includes(kept as Density) ? (kept as Density) : "normal";
}

export function apply_density(density: Density, root: HTMLElement = document.documentElement): void {
  root.setAttribute("data-density", density);
}

function safe_storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

// ── Row ──────────────────────────────────────────────────────────────────────

export function DensityRow({ app_id }: { app_id: string }) {
  const [density, set_density] = useState(() => read_density(app_id));
  const choose = (next: Density): void => {
    set_density(next);
    apply_density(next);
    safe_storage()?.setItem(density_key(app_id), next);
  };
  return (
    <SettingRow label="Density" hint="How tall the rows of lists and tables are on this device.">
      <Segmented
        label="Density"
        choices={[
          { value: "compact", label: "Compact" },
          { value: "normal", label: "Normal" },
          { value: "comfortable", label: "Comfortable" },
        ]}
        value={density}
        on_change={choose}
      />
    </SettingRow>
  );
}
