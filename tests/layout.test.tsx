// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Dialog } from "../src/web/react/dialog.tsx";
import { ChangedHint, Crumbs, FollowedRow, FormFields, FormGroup, FormRow, FormSection, moved, PageHeading, PathText, RowActions, Section, SelectionBar, SettingRow, SettingsGroup, SettingsPage, Stack, Tabs } from "../src/web/react/layout.tsx";

afterEach(cleanup);

describe("form group", () => {
  test("folds its contents under the summary, open when asked, and keeps the reader's toggle", () => {
    const { container, rerender } = render(<FormGroup summary="More nutrients" class_name="extra"><p>Iron</p></FormGroup>);
    const group = container.querySelector("details")!;
    expect(group.className).toBe("form-group extra");
    expect(group.open).toBe(false);
    expect(screen.getByText("More nutrients").tagName).toBe("SUMMARY");

    group.open = true;
    fireEvent(group, new Event("toggle"));
    rerender(<FormGroup summary="More nutrients" class_name="extra"><p>Iron</p></FormGroup>);
    expect(group.open).toBe(true);

    cleanup();
    render(<FormGroup summary="More" open><p>Zinc</p></FormGroup>);
    expect(document.querySelector("details")!.open).toBe(true);
  });
});

describe("page heading", () => {
  test("shows the title as the page's heading with its subtitle, banner, icon, actions and what follows", () => {
    render(
      <PageHeading title="Channels" subtitle="12 left" icon={<span>Icon</span>} banner="https://example.com/banner.png" actions={<button>Add</button>}>
        <p>Description</p>
      </PageHeading>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Channels" })).toBeTruthy();
    expect(screen.getByText("12 left").className).toBe("page-subtitle muted");
    expect(screen.getByRole("banner").className).toBe("page-head");
    expect(screen.getByRole("banner").querySelector("img.page-banner")?.getAttribute("src")).toBe("https://example.com/banner.png");
    expect(screen.getByRole("button", { name: "Add" }).closest(".head-actions")).toBeTruthy();
    expect(screen.getByText("Icon").closest(".page-identity")).toBeTruthy();
    expect(screen.getByText("Description")).toBeTruthy();
  });

  test("takes a banner of the app's own and leaves out what it is not given", () => {
    render(<PageHeading title="Settings" banner={<div>Own banner</div>} class_name="settings-head" />);

    expect(screen.getByText("Own banner")).toBeTruthy();
    expect(screen.getByRole("banner").className).toBe("page-head settings-head");
    expect(screen.getByRole("banner").querySelector(".head-actions, .page-subtitle, img")).toBeNull();
  });
});

describe("panels and settings", () => {
  test("a section takes a class and a context menu", () => {
    const on_context_menu = vi.fn();
    render(<Section title="Tags" class_name="tag-panel" on_context_menu={on_context_menu}>Body</Section>);
    const panel = screen.getByText("Body").closest("section")!;

    fireEvent.contextMenu(panel);

    expect(panel.className).toBe("panel tag-panel");
    expect(on_context_menu).toHaveBeenCalled();
  });

  test("a section's title is a second-level heading unless a level is given", () => {
    render(<><Section title="Folders">Body</Section><Section title="Advanced" level={3}>More</Section></>);

    expect(screen.getByRole("heading", { level: 2, name: "Folders" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Advanced" })).toBeTruthy();
  });

  test("a section folds from its head or its chevron, but not from its tools", () => {
    const on_toggle = vi.fn();
    const { rerender } = render(<Section title="CPU" tools={<button type="button">Poll</button>} fold={{ open: false, on_toggle }} />);
    const panel = screen.getByRole("heading", { name: "CPU" }).closest("section")!;
    const chevron = screen.getByRole("button", { name: "Open" });

    expect(panel.className).toBe("panel folds folded");
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("heading", { name: "CPU" }));
    fireEvent.click(chevron);
    fireEvent.click(screen.getByRole("button", { name: "Poll" }));
    expect(on_toggle).toHaveBeenCalledTimes(2);

    rerender(<Section title="CPU" fold={{ open: true, on_toggle }}>Readings</Section>);
    expect(panel.className).toBe("panel folds");
    expect(screen.getByRole("button", { name: "Fold" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("a settings group takes any heading, and a row a class", () => {
    render(<SettingsGroup heading={<em>Views</em>}><SettingRow label="Order" class_name="list-row">x</SettingRow></SettingsGroup>);

    expect(screen.getByRole("heading").innerHTML).toBe("<em>Views</em>");
    expect(screen.getByText("Order").closest(".setting-row")!.className).toBe("setting-row list-row");
  });

  test("a settings group with a null heading leaves the heading out", () => {
    render(<SettingsGroup heading={null} hint="Kept here"><SettingRow label="Order">x</SettingRow></SettingsGroup>);

    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("Kept here")).toBeTruthy();
  });
});

describe("settings page", () => {
  const categories = [
    { heading: "General", sections: [{ id: "views", heading: "Views", content: <p>Views body</p> }] },
    { heading: "Data", sections: [{ id: "backups", heading: "Backups", hint: "Kept nightly", content: <p>Backups body</p> }] },
  ];

  test("lists every section in an outline under its category, marking the first as the one being read", () => {
    render(<SettingsPage categories={categories} />);

    const outline = screen.getByRole("navigation", { name: "Settings sections" });
    expect([...outline.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["Views", "Backups"]);
    expect(screen.getByRole("link", { name: "Views" }).getAttribute("aria-current")).toBe("location");
    expect(screen.getByRole("heading", { level: 2, name: "Data" }).className).toBe("settings-category-heading");
    expect(screen.getByText("Backups body").closest(".settings-section")!.id).toBe("settings-backups");
    expect(document.getElementById("settings-backups")!.style.scrollMarginTop).toContain("--covered-height");
  });

  test("marks the section clicked in the outline", () => {
    render(<SettingsPage categories={categories} />);

    fireEvent.click(screen.getByRole("link", { name: "Backups" }));

    expect(screen.getByRole("link", { name: "Backups" }).getAttribute("aria-current")).toBe("location");
    expect(screen.getByRole("link", { name: "Views" }).getAttribute("aria-current")).toBeNull();
  });
});

describe("row actions", () => {
  test("moves an item along and removes it, the ends' buttons disabled", () => {
    const on_move = vi.fn();
    const on_remove = vi.fn();
    render(<RowActions index={0} count={2} on_move={on_move} on_remove={on_remove} remove_label="Remove Weekly" />);

    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Move up" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Weekly" }));

    expect(on_move).toHaveBeenCalledWith(0, 1);
    expect(on_remove).toHaveBeenCalled();
  });

  test("has no remove button without on_remove", () => {
    render(<RowActions index={1} count={2} on_move={() => {}} remove_label="Remove Weekly" />);

    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Move down" }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Remove Weekly" })).toBeNull();
  });

  test("moved moves one item to a new index", () => {
    expect(moved(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moved(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], 5, 0)).toEqual(["a", "b", "c"]);
  });
});

describe("SelectionBar", () => {
  test("says how many are picked, offers Select all while some are left, and clears", () => {
    const on_clear = vi.fn();
    const on_select_all = vi.fn();
    const { rerender } = render(<SelectionBar count={2} total={5} on_clear={on_clear} on_select_all={on_select_all}><button>Delete</button></SelectionBar>);

    expect(screen.getByRole("toolbar", { name: "Selected rows" }).textContent).toContain("2 selected");
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(on_select_all).toHaveBeenCalledOnce();
    expect(on_clear).toHaveBeenCalledOnce();

    rerender(<SelectionBar count={5} total={5} on_clear={on_clear} on_select_all={on_select_all}><button>Delete</button></SelectionBar>);
    expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
  });

  test("separates the thousands of a large count", () => {
    render(<SelectionBar count={60000} total={60000} on_clear={() => {}} on_select_all={() => {}}>{null}</SelectionBar>);

    expect(screen.getByRole("toolbar", { name: "Selected rows" }).textContent).toContain("60,000 selected");
  });
});

describe("page heading level", () => {
  test("renders the title at the level given, for a heading inside a dialog or panel", () => {
    render(<PageHeading title="Music folders" level={2} />);

    expect(screen.getByRole("heading", { level: 2, name: "Music folders" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("tabs", () => {
  test("are a named group inside the page, not a navigation landmark", () => {
    render(<Tabs label="Views" items={[{ id: "list", label: "List" }, { id: "board", label: "Board" }]} active="board" />);

    expect(screen.queryByRole("navigation")).toBeNull();
    const tabs = screen.getByRole("group", { name: "Views" });
    expect(within(tabs).getByRole("button", { name: "Board" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("crumbs and paths", () => {
  test("separates the steps with chevrons, linking, running a function or marking where the reader is", () => {
    const open_home = vi.fn();
    render(<Crumbs items={[["All", "#/all"], ["Home", open_home], ["Garden", null]]} />);
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });

    expect(trail.textContent).toBe("All › Home › Garden");
    expect(screen.getByRole("link", { name: "All" }).getAttribute("href")).toBe("#/all");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(open_home).toHaveBeenCalledOnce();
    expect(screen.getByText("Garden").getAttribute("aria-current")).toBe("page");
  });

  test("shows a path as plain text with chevrons between its names", () => {
    const { container } = render(<PathText names={["Protein", "Meat", "Poultry"]} />);

    expect(container.textContent).toBe("Protein › Meat › Poultry");
    expect(container.querySelectorAll("[aria-hidden]")).toHaveLength(0);
  });
});

describe("where a row puts its control", () => {
  test("beside its text in settings, and below its label in a form or a dialog", () => {
    const rows = (
      <>
        <SettingRow label="Density" hint="How tall rows are.">
          <button type="button">Normal</button>
        </SettingRow>
        <FormRow label="Name" id="name">
          <input id="name" />
        </FormRow>
        <SettingRow label="Notes" wide>
          <textarea />
        </SettingRow>
      </>
    );
    const classes = () => ["Density", "Name", "Notes"].map((label) => screen.getByText(label).closest(".setting-row")!.className);

    render(rows);
    expect(classes()).toEqual(["setting-row", "setting-row", "setting-row list"]);
    cleanup();
    render(<FormFields>{rows}</FormFields>);
    expect(classes()).toEqual(["setting-row label-above", "setting-row label-above", "setting-row list"]);
    cleanup();
    render(<Dialog title="Create a token" on_close={() => {}}>{rows}</Dialog>);
    expect(classes()).toEqual(["setting-row label-above", "setting-row label-above", "setting-row list"]);
  });
});

// The sheet with the card's rules and the Off/On switch, from Halon 0.50.11 on; an older one installed skips this.
const sheet = readFileSync(createRequire(import.meta.url).resolve("@x-tech-laboratories/halon/halon.css"), "utf8");

describe.runIf(sheet.includes("button.off-on"))("the card's rules, as Halon's sheet draws them", () => {
  test("one rule between every two neighbouring sections, whatever their kind, and none above the first", () => {
    const style = document.createElement("style");
    style.textContent = sheet;
    document.head.append(style);
    render(
      <FormSection heading="Adding tasks">
        <Stack tight>
          <SettingRow label="Syntax">
            <select />
          </SettingRow>
          <dl className="examples" />
        </Stack>
        <fieldset disabled style={{ display: "contents" }}>
          <SettingRow label="Subtasks start with their parent's tags">
            <button type="button">Off</button>
          </SettingRow>
        </fieldset>
        <FormRow label="Hidden" id="hidden" hidden>
          <input id="hidden" />
        </FormRow>
        <p className="note">A note.</p>
        <SettingRow label="Last">
          <button type="button">On</button>
        </SettingRow>
      </FormSection>,
    );
    // The sheet's rules that draw a line, read from the stylesheet itself; an element gets one where a selector matches it.
    const rules = [...style.sheet!.cssRules].filter((each): each is CSSStyleRule => each instanceof CSSStyleRule);
    const style_of = (each: CSSStyleRule, side: "top" | "bottom") => each.style.getPropertyValue(`border-${side}-style`) || each.style.getPropertyValue(`border-${side}`);
    const drawn = (side: "top" | "bottom") => rules.filter((each) => /solid/.test(style_of(each, side)));
    const lined = (element: Element, side: "top" | "bottom") =>
      drawn(side).some((each) => element.matches(each.selectorText)) && !rules.some((each) => /none/.test(style_of(each, side)) && element.matches(each.selectorText));
    const card = screen.getByRole("heading", { name: "Adding tasks" }).nextElementSibling!;
    const [stack, fieldset, , note, last] = [...card.children];
    expect([stack!, fieldset!.firstElementChild!, note!, last!].map((section) => lined(section, "top"))).toEqual([false, true, true, true]);
    expect(["Syntax", "Subtasks start with their parent's tags", "Last"].some((label) => lined(screen.getByText(label).closest(".setting-row")!, "bottom"))).toBe(false);
    style.remove();
  });
});

describe("changed and followed values", () => {
  test("a changed field shows a Changed badge with its own Reset", () => {
    const on_reset = vi.fn();
    render(<SettingRow label="Waist" hint={<ChangedHint label="Waist" on_reset={on_reset} />}>x</SettingRow>);
    expect(screen.getByText("Changed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset Waist" }));
    expect(on_reset).toHaveBeenCalled();
  });

  test("a followed setting shows its value read-only with a link to where it is set", () => {
    render(<FollowedRow label="Protein (g)" value="140 g" value_label="Protein target" source="the plan on Goals" href="#/goals" note="Until then, the preset's." />);
    expect(screen.getByLabelText("Protein target").textContent).toBe("140 g");
    expect(screen.getByRole("link", { name: "the plan on Goals" }).getAttribute("href")).toBe("#/goals");
    expect(screen.getByText(/Until then, the preset's\./)).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });
});
