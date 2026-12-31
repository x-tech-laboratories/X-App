// A page's own dashboards, as the base app draws them above the page: the app declares the data its cards may chart,
// its ready-made cards and the dashboard each person starts with, and every person arranges their own, kept with their
// account or, with no one signed in, on this device. The tabs' menu adds, renames, duplicates, resets and deletes them.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createContext, useContext, type ReactNode } from "react";

import { clean_page_dashboards, type Dashboard, type PageDashboards, type EntityDataSetOptions } from "../../dashboard.ts";
import type { AccountPrefsClient } from "../../web/react/account_prefs.ts";
import { use_account_pref } from "../../web/react/account_prefs.ts";
import { Dashboards, type DataSource, type ReadyCardKind } from "../../web/react/dashboard.tsx";
import { use_pref } from "../../web/react/prefs.ts";
import { Failure, Skeleton } from "../../web/react/states.tsx";
import { toast } from "../../web/react/toasts.tsx";
import { data_watch } from "./page.ts";

// ── Declaring ────────────────────────────────────────────────────────────────

export interface EntityDashboardSource extends EntityDataSetOptions {
  entity: string;
  // Optional custom loader; defaults to the entity's generated list_<plural> call.
  load?: () => Promise<readonly Readonly<Record<string, unknown>>[]>;
}

export interface PageDashboard {
  data_sources?: DataSource[];
  // Manifest entity names (or source specs) automatically turned into chartable DataSources.
  entities?: readonly (string | EntityDashboardSource)[];
  ready_cards?: ReadyCardKind[];
  // The dashboard a person starts with and Reset puts back, such as the charts the page showed before; empty unless set.
  initial?: () => Dashboard;
  // "only" shows the dashboards in place of the page's own view on its main route, "below" after it, such as a month's
  // report with its trend beneath, and "inline" wherever the view puts `PageDashboardsHere`, such as under its heading;
  // above it unless set.
  place?: "above" | "below" | "inline" | "only";
  // How often the cards' data loads again by itself, beside each change the app announces; once a minute unless set.
  refresh_in_milliseconds?: number;
}

// The account preference every page's dashboards are kept under, which the base app's server allows.
export const page_dashboards_pref = "dashboards";

// ── Placing ──────────────────────────────────────────────────────────────────

const PlacedDashboards = createContext<ReactNode>(null);

// Hands a page's dashboards to the `PageDashboardsHere` its view draws, for a page whose dashboards go "inline".
export function PageDashboardsProvider({ dashboards, children }: { dashboards: ReactNode; children: ReactNode }) {
  return <PlacedDashboards.Provider value={dashboards}>{children}</PlacedDashboards.Provider>;
}

// Where a page that places its dashboards "inline" draws them in its view; nothing on any other page or route.
export function PageDashboardsHere() {
  return <>{useContext(PlacedDashboards)}</>;
}

// ── Keeping ──────────────────────────────────────────────────────────────────

const no_dashboards: PageDashboards = {};

const is_page_dashboards = (value: unknown): value is PageDashboards =>
  typeof value === "object" && value !== null && JSON.stringify(clean_page_dashboards(value)) === JSON.stringify(value);

type Kept = [PageDashboards, (next: PageDashboards) => void, "loading" | "loaded" | "failed", string | null];

function use_kept_on_account(client: AccountPrefsClient): Kept {
  const [value, set, state] = use_account_pref<PageDashboards>(client, page_dashboards_pref, no_dashboards, is_page_dashboards, {
    on_save_error: (message) => toast(message, { tone: "bad" }),
  });
  return [value, set, state.status, state.error];
}

function use_kept_here(app_id: string): Kept {
  const [value, set] = use_pref<PageDashboards>(`${app_id}.dashboards`, no_dashboards, is_page_dashboards);
  return [value, set, "loaded", null];
}

// ── Drawing ──────────────────────────────────────────────────────────────────

interface PageDashboardsProps {
  app_id: string;
  page_id: string;
  dashboard: PageDashboard;
  // The signed-in person's account calls, or null where no one signs in, such as a desktop app's own daemon.
  client: AccountPrefsClient | null;
  // A fixed width in pixels for the grid, such as in tests.
  width?: number;
}

export function PageDashboardsView(props: PageDashboardsProps) {
  return props.client ? <OnAccount {...props} client={props.client} /> : <Here {...props} />;
}

function OnAccount(props: PageDashboardsProps & { client: AccountPrefsClient }) {
  return <Shown {...props} kept={use_kept_on_account(props.client)} />;
}

function Here(props: PageDashboardsProps) {
  return <Shown {...props} kept={use_kept_here(props.app_id)} />;
}

function Shown({ app_id, page_id, dashboard, kept, width }: PageDashboardsProps & { kept: Kept }) {
  const [all, set_all, status, error] = kept;
  const [active, set_active] = use_pref<string>(`${app_id}.dashboard.${page_id}`, "");
  if (status === "loading") return <Skeleton lines={6} />;
  if (status === "failed") return <Failure error={error} retry={() => window.location.reload()} />;
  return (
    <Dashboards
      dashboards={all[page_id] ?? []}
      on_change={(next) => set_all({ ...all, [page_id]: next })}
      active={active || null}
      on_select={set_active}
      data_sources={dashboard.data_sources ?? []}
      ready_cards={dashboard.ready_cards ?? []}
      refresh={{ watch: data_watch, refresh_in_milliseconds: dashboard.refresh_in_milliseconds ?? 60_000 }}
      {...(dashboard.initial ? { new_dashboard: dashboard.initial } : {})}
      {...(width !== undefined ? { width } : {})}
    />
  );
}
