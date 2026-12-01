// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PageDashboardsView, type PageDashboard } from "../src/app/web/page_dashboards.tsx";
import { clean_page_dashboards, new_chart_card, type Dashboard } from "../src/dashboard.ts";
import type { AccountPref } from "../src/web/accounts.ts";
import type { AccountPrefsClient } from "../src/web/react/account_prefs.ts";
import type { DataSource } from "../src/web/react/dashboard.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const jobs: DataSource = {
  id: "jobs",
  label: "Jobs",
  fields: [{ id: "state", label: "State", kind: "text" }],
  load: async () => [{ state: "succeeded" }, { state: "failed" }, { state: "succeeded" }],
};

const starting = (): Dashboard => ({ id: "start", name: "Jobs", cards: [{ ...new_chart_card("count", jobs), title: "Jobs run" }], places: [] });

const declared: PageDashboard = { data_sources: [jobs], initial: starting };

function fake_client(stored: Record<string, unknown> = {}): AccountPrefsClient {
  return {
    pref: async <Value,>(key: string) => ({ key, value: (stored[key] ?? null) as Value | null, changed_epoch: key in stored ? 1 : null }) as AccountPref<Value>,
    set_pref: async <Value,>(key: string, value: Value) => ({ key, value, changed_epoch: 1 }),
  };
}

describe("a page's dashboards", () => {
  it("start as the page declares them and work their cards out from its data", async () => {
    render(<PageDashboardsView app_id="x-test" page_id="overview" dashboard={declared} client={null} width={900} />);

    expect(await screen.findByRole("button", { name: "Jobs" })).toBeTruthy();
    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dashboard actions" })).toBeTruthy();
  });

  it("show the person's own saved for this page, and another page's are left alone", async () => {
    const mine: Dashboard = { id: "mine", name: "Mine", cards: [], places: [] };
    const client = fake_client({ dashboards: { overview: [mine], other: [starting()] } });
    render(<PageDashboardsView app_id="x-test" page_id="overview" dashboard={declared} client={client} width={900} />);

    expect(await screen.findByRole("button", { name: "Mine" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Jobs" })).toBeNull());
  });
});

describe("every page's saved dashboards", () => {
  it("keep each page's well-formed dashboards and leave out what is not one", () => {
    const mine: Dashboard = { id: "mine", name: "Mine", cards: [], places: [] };

    expect(clean_page_dashboards({ overview: [mine, "nonsense"], "": [mine], [ "x".repeat(101) ]: [mine] })).toEqual({ overview: [mine] });
    expect(clean_page_dashboards([mine])).toEqual({});
    expect(clean_page_dashboards(null)).toEqual({});
  });
});
