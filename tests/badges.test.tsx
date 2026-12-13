// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { Badge, Chip, MonitorBadge, StatusPill, ToneBadge, WordBadge, sentence_case, state_words } from "../src/web/react/badges.tsx";

test("a badge shows its text with its tone as a class", () => {
  render(<Badge tone="good">Healthy</Badge>);

  expect(screen.getByText("Healthy").className).toContain("good");
});

test("a status pill shows its dot's tone, its text and its action", () => {
  render(<StatusPill tone="warn" busy label="Paused" action={<button>Resume</button>} title="Background research" />);

  const pill = screen.getByTitle("Background research");
  expect(pill.querySelector(".status-dot")!.className).toBe("status-dot tone-warn busy");
  expect(screen.getByText("Paused")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
});

test("a chip in its item's colour is tinted with it and can be removed", () => {
  const remove = vi.fn();
  render(<Chip color="#ff0000" dashed on_remove={remove} remove_label="Remove tag Home">Home</Chip>);

  const chip = screen.getByText("Home");
  expect(chip.className).toBe("chip has-color dashed");
  expect(chip.style.getPropertyValue("--item-color")).toBe("#ff0000");
  fireEvent.click(screen.getByRole("button", { name: "Remove tag Home" }));
  expect(remove).toHaveBeenCalledOnce();
});

test("every state word is in sentence case, and a word badge shows it in its one tone with its detail on hover", () => {
  for (const [text] of Object.values(state_words)) expect(text === "OK" || text === sentence_case(text)).toBe(true);

  render(<WordBadge word="waiting" detail="Its host's agent is away" />);

  const badge = screen.getByText("Waiting");
  expect(badge.className).toBe("badge tone-warn");
  expect(badge.title).toBe("Its host's agent is away");
});

test("a monitor badge words a status from the shared vocabulary, and one never checked as not checked", () => {
  render(<><MonitorBadge status="online" /><MonitorBadge status="unavailable" /><MonitorBadge status={null} /></>);

  expect(screen.getByText("OK").className).toBe("badge tone-good");
  expect(screen.getByText("Unreachable").className).toBe("badge tone-warn");
  expect(screen.getByText("Not checked").className).toBe("badge tone-none");
});

test("a tone badge shows a state's raw name in sentence case", () => {
  render(<ToneBadge tones={{ never_enrolled: "warn" }} state="never_enrolled" />);

  expect(screen.getByText("Never enrolled").className).toBe("badge tone-warn");
});

test("a word badge's own text keeps the word's tone and is shown in sentence case", () => {
  render(<><WordBadge word="waiting" text="waiting for agent" /><WordBadge word="ok" text="TLS only" /><WordBadge word="warning" text="NEEDS_KEY" /></>);

  expect(screen.getByText("Waiting for agent").className).toBe("badge tone-warn");
  expect(screen.getByText("TLS only").className).toBe("badge tone-good");
  expect(screen.getByText("Needs key").className).toBe("badge tone-warn");
});
