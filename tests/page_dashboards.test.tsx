// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { with_dashboards } from "../src/app/web/app_page.tsx";
import { PageDashboardsHere, PageDashboardsView, type PageDashboard } from "../src/app/web/page_dashboards.tsx";
import type { AppPage } from "../src/app/web/settings_page.tsx";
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

describe("a page with dashboards", () => {
  const page = (place?: PageDashboard["place"]): AppPage => ({ id: "report", label: "Report", view: () => <p>The month</p>, dashboard: { ...declared, place } });
  const order = () => [...document.querySelectorAll("p, [role=tablist], button")].map((node) => node.textContent).filter((text) => text === "The month" || text === "Jobs");

  it("draws them above its view unless it says otherwise", async () => {
    render(<>{with_dashboards(page(), [], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    expect(order()).toEqual(["Jobs", "The month"]);
  });

  it("draws them below its view, or in its place", async () => {
    render(<>{with_dashboards(page("below"), [], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    expect(order()).toEqual(["The month", "Jobs"]);
    cleanup();
    render(<>{with_dashboards(page("only"), [], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    expect(screen.queryByText("The month")).toBeNull();
  });

  it("draws them where its view puts them, and nowhere on a page that does not place them so", async () => {
    const placing: AppPage = { ...page("inline"), view: () => <><p>The month</p><PageDashboardsHere /><p>Lines</p></> };
    render(<>{with_dashboards(placing, [], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    expect([...document.querySelectorAll("p, button")].map((node) => node.textContent).filter((text) => ["The month", "Jobs", "Lines"].includes(text ?? ""))).toEqual(["The month", "Jobs", "Lines"]);
    cleanup();
    render(<PageDashboardsHere />);
    expect(document.body.textContent).toBe("");
  });

  it("shows only its view on a route below it", () => {
    render(<>{with_dashboards(page(), ["2026-11"], "x-test", null)}</>);
    expect(screen.getByText("The month")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Jobs" })).toBeNull();
  });

  it("shows a subpage's own dashboards on the subpage's route, or the first subpage's on the page's", async () => {
    const parent: AppPage = {
      id: "books",
      label: "Books",
      children: [{ id: "goals", label: "Goals", dashboard: declared }, { id: "library", label: "Library" }],
      view: (parts) => <p>{parts[0] ?? "goals"}</p>,
    };
    render(<>{with_dashboards(parent, ["goals"], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    cleanup();
    render(<>{with_dashboards(parent, [], "x-test", null)}</>);
    await screen.findByRole("button", { name: "Jobs" });
    cleanup();
    render(<>{with_dashboards(parent, ["library"], "x-test", null)}</>);
    expect(screen.getByText("library")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Jobs" })).toBeNull();
    cleanup();
    render(<>{with_dashboards(parent, ["goals", "2026"], "x-test", null)}</>);
    expect(screen.queryByRole("button", { name: "Jobs" })).toBeNull();
  });
});
