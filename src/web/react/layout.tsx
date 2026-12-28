// The pieces a page is laid out with: the page heading, panels and groups of them, facts, tiles, cards, tabs, breadcrumbs, toolbars, steppers, settings pages and rows, and list row buttons.

import { createContext, Fragment, useContext, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { Badge, type Tone } from "./badges.tsx";
import { format_count } from "../format.ts";
import { Outline } from "./outline.tsx";
import type { ItemGroup } from "../../grouping.ts";
import { FoldIcon } from "./icons.tsx";

export { moved } from "../tables.ts";

// ── Heading ──────────────────────────────────────────────────────────────────

interface PageHeadingProps {
  title: ReactNode;
  // A muted line under the title, such as a count or a date.
  subtitle?: ReactNode;
  // A picture before the title, such as a channel's avatar.
  icon?: ReactNode;
  // A wide picture above the title, as a URL or an element of the app's own.
  banner?: string | ReactNode;
  // The page's buttons, on the title's right.
  actions?: ReactNode;
  class_name?: string;
  // The title's heading level, 1 for a page and 2 or 3 inside a dialog or panel.
  level?: 1 | 2 | 3;
  // What follows the title, such as a description or the page's tabs.
  children?: ReactNode;
}

// A page's heading: an optional banner, the title with its icon and subtitle, and the page's buttons.
export function PageHeading({ title, subtitle, icon, banner, actions, class_name, level = 1, children }: PageHeadingProps) {
  const Title = `h${level}` as const;
  return (
    <header className={class_name ? `page-head ${class_name}` : "page-head"}>
      {typeof banner === "string" ? <img className="page-banner" src={banner} alt="" loading="lazy" /> : banner}
      <div className="page-title spread">
        <div className="page-identity">
          {icon}
          <div>
            <Title>{title}</Title>
            {subtitle && <p className="page-subtitle muted">{subtitle}</p>}
          </div>
        </div>
        {actions && <div className="head-actions">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

// ── Panels ───────────────────────────────────────────────────────────────────

interface SectionProps {
  title: ReactNode;
  tools?: ReactNode;
  class_name?: string;
  on_context_menu?: (event: MouseEvent<HTMLElement>) => void;
  // The title's heading level, 2 on a page and 3 or 4 inside a dialog or under another section.
  level?: 2 | 3 | 4;
  // A section that folds: whether it is open, and what a click on its head or its chevron does. The app keeps the
  // state, and leaves out its children while it is shut.
  fold?: { open: boolean; on_toggle: () => void };
  children?: ReactNode;
}

export function Section({ title, tools, class_name, on_context_menu, level = 2, fold, children }: SectionProps) {
  const Title = `h${level}` as const;
  const classes = ["panel", fold && "folds", fold && !fold.open && "folded", class_name].filter(Boolean).join(" ");
  return (
    <section className={classes} onContextMenu={on_context_menu}>
      <div className="panel-head" onClick={fold ? (event) => { if (!(event.target as HTMLElement).closest(".panel-tools, button")) fold.on_toggle(); } : undefined}>
        {fold && <button type="button" className="tree-toggle" aria-expanded={fold.open} aria-label={fold.open ? "Fold" : "Open"} onClick={fold.on_toggle}><FoldIcon open={fold.open} /></button>}
        <Title>{title}</Title>
        {tools && <div className="panel-tools">{tools}</div>}
      </div>
      {children}
    </section>
  );
}

interface GroupSectionsProps<Item> {
  groups: ItemGroup<Item>[];
  // A group's heading from its key, null being the items with none.
  name_of: (key: string | null) => string;
  level?: 2 | 3 | 4;
  // What shows under a group's heading, such as its items as tiles or a table.
  children: (items: Item[], name: string) => ReactNode;
}

// A section per group from `group_items`, headed by its name and how many items it holds.
export function GroupSections<Item>({ groups, name_of, level, children }: GroupSectionsProps<Item>) {
  return groups.map((group) => {
    const name = name_of(group.key);
    return (
      <Section key={group.key ?? "\u0000none"} level={level} title={<>{name} <span className="group-count">{format_count(group.items.length)}</span></>}>
        {children(group.items, name)}
      </Section>
    );
  });
}

// A part of a form or page folded under a line that opens it, such as "More options": Halon's .form-group.
export function FormGroup({ summary, open = false, class_name, on_toggle, children }: { summary: ReactNode; open?: boolean; class_name?: string; on_toggle?: (open: boolean) => void; children: ReactNode }) {
  const [is_open, set_open] = useState(open);
  return (
    <details className={class_name ? `form-group ${class_name}` : "form-group"} open={is_open} onToggle={(event) => (set_open(event.currentTarget.open), on_toggle?.(event.currentTarget.open))}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

export type Fact = [label: string, value: ReactNode, class_name?: string];

// Labelled values in a grid of tiles, or as rows of label and value for long values such as paths.
export function Facts({ rows, layout = "grid" }: { rows: (Fact | null | false)[]; layout?: "grid" | "rows" }) {
  return (
    <dl className={layout === "rows" ? "facts facts-rows" : "facts"}>
      {rows.filter((row): row is Fact => Boolean(row)).map(([label, value, class_name]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={class_name}>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

// A stack of panels or blocks spaced by its gap, tighter when tight.
export function Stack({ tight = false, children }: { tight?: boolean; children: ReactNode }) {
  return <div className={tight ? "stack tight" : "stack"}>{children}</div>;
}

// ── Tiles and cards ──────────────────────────────────────────────────────────

interface TileProps {
  label: string;
  value: ReactNode;
  // Marks the tile's edge, as does a class such as tone-edge-warn.
  tone?: Tone;
  class_name?: string | null;
  href?: string;
  // Puts the figure above its label rather than below it.
  value_first?: boolean;
}

// One headline figure and its label.
export function Tile({ label, value, tone, class_name, href, value_first = false }: TileProps) {
  const tile_class = ["tile", tone && tone !== "none" && `tile-${tone}`, class_name].filter(Boolean).join(" ");
  const label_part = <div className="tile-label">{label}</div>;
  const value_part = <div className="tile-value">{value}</div>;
  const children = value_first ? <>{value_part}{label_part}</> : <>{label_part}{value_part}</>;
  return href ? <a className={tile_class} href={href}>{children}</a> : <div className={tile_class}>{children}</div>;
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="tiles">{children}</div>;
}

interface CardProps {
  title: ReactNode;
  subtitle?: ReactNode;
  badge?: ReactNode;
  // A class such as tone-edge-bad that marks the card's edge.
  class_name?: string;
  href?: string;
  on_click?: () => void;
  children?: ReactNode;
}

// A titled card for one thing among many, laid out in a grid of Cards.
export function Card({ title, subtitle, badge, class_name, href, on_click, children }: CardProps) {
  const card_class = class_name ? `card ${class_name}` : "card";
  const body = (
    <>
      <div className="card-head"><strong>{title}</strong>{badge}</div>
      {subtitle && <div className="muted card-host">{subtitle}</div>}
      {children}
    </>
  );
  if (href) return <a className={card_class} href={href}>{body}</a>;
  if (on_click) return <button type="button" className={card_class} onClick={on_click}>{body}</button>;
  return <div className={card_class}>{body}</div>;
}

export function Cards({ children }: { children: ReactNode }) {
  return <div className="grid">{children}</div>;
}

// ── Navigation ───────────────────────────────────────────────────────────────

export interface TabItem<Id extends string> {
  id: Id;
  label: string;
  // A tab links to its page, or is chosen by on_select when it has no link.
  href?: string;
}

// A named group, not a navigation landmark: tabs within a page are not the site's navigation.
export function Tabs<Id extends string>({ items, active, label = "Sections", on_select }: { items: TabItem<Id>[]; active: Id; label?: string; on_select?: (id: Id) => void }) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {items.map((item) => {
        const tab_class = item.id === active ? "tab active" : "tab";
        const current = item.id === active ? "page" : undefined;
        return item.href
          ? <a key={item.id} className={tab_class} href={item.href} aria-current={current}>{item.label}</a>
          : <button key={item.id} type="button" className={tab_class} aria-current={current} onClick={() => on_select?.(item.id)}>{item.label}</button>;
      })}
    </div>
  );
}

// The chevron between the steps of a path, such as "Protein › Meat".
export const path_separator = "›";

// Hidden from screen readers in a trail, whose steps are read one by one, and read out in plain text.
function PathSeparator({ hidden = true }: { hidden?: boolean }) {
  return <span className="muted" aria-hidden={hidden || undefined}> {path_separator} </span>;
}

// A step links to a page, runs a function such as opening a folder, or is null for where the reader is.
export type CrumbTarget = string | (() => void) | null;

export function Crumbs({ items }: { items: [label: string, target: CrumbTarget][] }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {items.map(([label, target], index) => (
        <Fragment key={index}>
          {index > 0 && <PathSeparator />}
          {typeof target === "string" ? (
            <a href={target}>{label}</a>
          ) : target ? (
            <button type="button" className="link" onClick={target}>{label}</button>
          ) : (
            <span aria-current="page">{label}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

// A path shown as plain text with chevrons between its names, such as a category inside another.
export function PathText({ names }: { names: string[] }) {
  return (
    <span className="tree-path">
      {names.map((name, index) => (
        <Fragment key={index}>
          {index > 0 && <PathSeparator hidden={false} />}
          {name}
        </Fragment>
      ))}
    </span>
  );
}

// ── Toolbars ─────────────────────────────────────────────────────────────────

export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="toolbar">{children}</div>;
}

interface Step {
  text: string;
  href: string | null;
}

// Steps to the item before or after this one, each a link or a dead button when there is none, with where this one stands between.
export function Stepper({ label, previous, position, next }: { label: string; previous: Step; position: ReactNode; next: Step }) {
  const step = (target: Step) => target.href === null
    ? <button disabled>{target.text}</button>
    : <a className="button" href={target.href}>{target.text}</a>;
  return <div className="stepper" role="group" aria-label={label}>{step(previous)}<span className="muted">{position}</span>{step(next)}</div>;
}

// ── Settings ─────────────────────────────────────────────────────────────────

// A section of a form or of settings: its heading over a card whose rows are parted by lines; a section placed inside
// one that already names it leaves the heading out with null.
export function FormSection({ heading, hint, children }: { heading: ReactNode | null; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="form-section">
      {heading !== null && <h3 className="settings-heading">{heading}</h3>}
      {hint && <p className="setting-hint">{hint}</p>}
      <div className="form-section-card">{children}</div>
    </section>
  );
}

// Settings pages group their rows the same way as forms.
export const SettingsGroup = FormSection;

// Where a row puts its control: beside its text as in settings, or below its label as in a form (a dialog, a spec's form).
const RowPlacement = createContext<"beside" | "below">("beside");

// Rows inside are drawn as a form's: each control below its label.
export function FormFields({ children }: { children: ReactNode }) {
  return <RowPlacement.Provider value="below">{children}</RowPlacement.Provider>;
}

// Rows inside are drawn as in settings, each control beside its label, such as a list of short facts in a dialog.
export function RowsBeside({ children }: { children: ReactNode }) {
  return <RowPlacement.Provider value="beside">{children}</RowPlacement.Provider>;
}

// A row's classes: a wide one takes the whole width, and in a form the control goes below its label.
function row_classes(wide: boolean, placement: "beside" | "below", class_name?: string): string {
  return ["setting-row", wide && "list", !wide && placement === "below" && "label-above", class_name].filter(Boolean).join(" ");
}

// A row's description, cut after two lines by the sheet, its whole text on hover.
function RowHint({ hint }: { hint: ReactNode }) {
  return <span className="setting-hint" title={typeof hint === "string" ? hint : undefined}>{hint}</span>;
}

// One row of a form or of settings: its name and hint at one side and its control at the other; as a label, clicking
// anywhere works its one control. A wide row, such as a table or a long text, takes the whole width under its name.
export function SettingRow({ label, hint, as_label = false, wide = false, class_name, children }: { label: ReactNode; hint?: ReactNode; as_label?: boolean; wide?: boolean; class_name?: string; children: ReactNode }) {
  const row_class = row_classes(wide, useContext(RowPlacement), class_name);
  const text = (
    <span className="setting-text">
      <span className="setting-label">{label}</span>
      {hint && <RowHint hint={hint} />}
    </span>
  );
  return as_label ? <label className={row_class}>{text}{children}</label> : <div className={row_class}>{text}{children}</div>;
}

// A what-if field's hint once its value was typed over the one it comes from: a Changed badge with its own Reset.
export function ChangedHint({ label, on_reset, words = { changed: "Changed", reset: "Reset" } }: { label: string; on_reset: () => void; words?: { changed: string; reset: string } }) {
  return (
    <span className="inline-row">
      <Badge tone="info">{words.changed}</Badge>
      <button type="button" className="small" aria-label={`${words.reset} ${label}`} onClick={on_reset}>{words.reset}</button>
    </span>
  );
}

// A setting another page sets, shown read-only with a link there, such as a target that follows the plan on Goals.
export function FollowedRow({ label, value, value_label, source, href, note, follows = "Follows" }: { label: ReactNode; value: ReactNode; value_label: string; source: ReactNode; href: string; note?: ReactNode; follows?: string }) {
  return (
    <SettingRow label={label} hint={<>{follows} <a href={href}>{source}</a>{"."}{note && <> {note}</>}</>}>
      <span className="number" aria-label={value_label}>{value}</span>
    </SettingRow>
  );
}

// ── Forms ────────────────────────────────────────────────────────────────────

// One field of a form, drawn as a setting row: its label, which names the control by id, and its hint at one side and
// the control at the other, or the control under its label in a form; wide gives a table or a long text the row's whole width.
export function FormRow({ label, id, hint, hidden = false, wide = false, children }: { label: ReactNode; id: string; hint?: ReactNode; hidden?: boolean; wide?: boolean; children: ReactNode }) {
  return (
    <div className={row_classes(wide, useContext(RowPlacement))} hidden={hidden}>
      <span className="setting-text">
        <label className="setting-label" htmlFor={id}>{label}</label>
        {hint && <RowHint hint={hint} />}
      </span>
      {children}
    </div>
  );
}

export interface SettingsSection {
  // Names the section's anchor, such as "backups".
  id: string;
  heading: string;
  hint?: ReactNode;
  content: ReactNode;
  // Folded shut under its heading, for settings most people never need, such as the daemon's; its content draws its
  // own groups rather than sitting in one card.
  folded?: boolean;
}

export interface SettingsCategory {
  heading: string;
  sections: SettingsSection[];
}

function section_anchor(id: string): string {
  return `settings-${id}`;
}

// A section jumped to stops below what the Shell's top bar covers.
const section_style = { scrollMarginTop: "calc(var(--covered-height, 0px) + var(--space-5))" };

interface SettingsPageProps {
  categories: SettingsCategory[];
  // The id of a section to bring into view; a new object brings it into view again.
  opened_at?: { section: string } | undefined;
}

// Every setting under its category's heading, with an outline beside them that jumps to a section and marks the one being read.
export function SettingsPage({ categories, opened_at }: SettingsPageProps) {
  const jump = useMemo(() => opened_at && { target: section_anchor(opened_at.section) }, [opened_at]);
  // A folded section named by the address opens.
  useEffect(() => {
    if (jump) document.getElementById(jump.target)?.querySelector(":scope > details")?.setAttribute("open", "");
  }, [jump]);
  const outline = categories.map((category) => ({
    heading: category.heading,
    items: category.sections.map((section) => ({ target: section_anchor(section.id), label: section.heading })),
  }));
  return (
    <div className="settings-page">
      <div className="settings-layout">
        <Outline groups={outline} label="Settings sections" class_name="settings-outline" opened_at={jump} />
        <div className="settings-sections">
          {categories.map((category) => (
            <section key={category.heading} className="settings-category">
              <h2 className="settings-category-heading">{category.heading}</h2>
              {category.sections.map((section) => (
                <div key={section.id} id={section_anchor(section.id)} className="settings-section" style={section_style}>
                  {section.folded ? (
                    <FormGroup summary={<h3 className="settings-heading" style={{ margin: 0 }}>{section.heading}</h3>}>
                      <div className="form-sections">
                        {section.hint && <p className="setting-hint">{section.hint}</p>}
                        {section.content}
                      </div>
                    </FormGroup>
                  ) : <SettingsGroup heading={section.heading} hint={section.hint}>{section.content}</SettingsGroup>}
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

interface RowActionsProps {
  index: number;
  count: number;
  on_move: (from: number, to: number) => void;
  on_remove?: () => void;
  // The remove button's name, such as "Remove Weekly".
  remove_label: string;
}

// The up, down and remove buttons of a row in an ordered list.
export function RowActions({ index, count, on_move, on_remove, remove_label }: RowActionsProps) {
  return (
    <span className="row-actions">
      <button type="button" className="icon" aria-label="Move up" disabled={index === 0} onClick={() => on_move(index, index - 1)}>↑</button>
      <button type="button" className="icon" aria-label="Move down" disabled={index === count - 1} onClick={() => on_move(index, index + 1)}>↓</button>
      {on_remove && <button type="button" className="icon remove" aria-label={remove_label} onClick={on_remove}>×</button>}
    </span>
  );
}

// ── Picked rows ──────────────────────────────────────────────────────────────

interface SelectionBarProps {
  // How many rows are picked, and how many are on screen to pick from.
  count: number;
  total: number;
  on_clear: () => void;
  on_select_all: () => void;
  // The actions for every picked row, such as Mark done and Delete.
  children: ReactNode;
}

// A bar floating at the foot of the page while rows are picked: how many, Select all, the actions, and a button that lets them go.
export function SelectionBar({ count, total, on_clear, on_select_all, children }: SelectionBarProps) {
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected rows">
      <button type="button" className="icon remove" aria-label="Clear selection" title="Clear selection (Esc)" onClick={on_clear}>✕</button>
      <span className="selection-count">{format_count(count)} selected</span>
      {count < total && <button type="button" onClick={on_select_all}>Select all</button>}
      <span className="selection-divider" aria-hidden="true" />
      {children}
    </div>
  );
}
