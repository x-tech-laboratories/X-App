// A button that opens a menu under itself, such as the ⋮ on a card; the Shell draws the menu.

import { useState, type MouseEvent, type ReactNode } from "react";
import { open_context_menu, type MenuItem } from "./menus.tsx";

interface MenuButtonProps {
  label: string;
  // The items, or a function that builds them as the menu opens.
  items: MenuItem[] | (() => MenuItem[]);
  // What the button shows, the three dots unless told otherwise.
  glyph?: ReactNode;
  // Words shown on a plain button with a caret after them, such as the groups a channel is in, in place of the glyph's
  // square icon button; the label still names it to screen readers.
  text?: ReactNode;
  class_name?: string;
}

export function MenuButton({ label, items, glyph = "⋮", text, class_name }: MenuButtonProps) {
  const [open, set_open] = useState(false);

  function open_menu(event: MouseEvent<HTMLButtonElement>): void {
    // The button may sit inside a link, such as a whole card that opens its video.
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    set_open(true);
    open_context_menu({ clientX: box.left, clientY: box.bottom, preventDefault: () => {} }, typeof items === "function" ? items() : items, () => set_open(false), event.currentTarget);
  }

  if (text !== undefined) {
    return (
      <button type="button" className={class_name ? `menu-trigger-text ${class_name}` : "menu-trigger-text"} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={open_menu}>
        {text} <span className="caret" aria-hidden="true">▾</span>
      </button>
    );
  }
  return (
    <button type="button" className={class_name ? `icon menu-trigger ${class_name}` : "icon menu-trigger"} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={open_menu}>
      {glyph}
    </button>
  );
}
