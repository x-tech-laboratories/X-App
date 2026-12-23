// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { About } from "../src/app/about.ts";
import { AboutRows } from "../src/app/web/about_section.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
});

const sha = "abc1234def5678abc1234def5678abc1234def56";
const stamped: About = { name: "X-Tasks", version: "1.1.0", commit: sha, dirty: false, build: "70", x_app_version: "0.224.12", license: "GPL-3.0-or-later", repository: "https://github.com/example/x-tasks" };

describe("the About section", () => {
  it("shows the answering build, its licence and source, and copies it in one line", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
    render(<><AboutRows read={async () => stamped} page={null} /><Toasts /></>);

    expect(await screen.findByText("X-Tasks 1.1.0")).toBeTruthy();
    screen.getByText("Build 70, commit abc1234");
    screen.getByText("0.224.12");
    screen.getByText("GPL-3.0-or-later");
    expect(screen.getByRole("link", { name: "github.com/example/x-tasks" }).getAttribute("href")).toBe("https://github.com/example/x-tasks");
    expect(screen.queryByText(/This window was built from/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy the version, build and commit in one line" }));
    await screen.findByText("Copied.");
    expect(copied).toEqual(["X-Tasks 1.1.0 (build 70, commit abc1234), X-App 0.224.12"]);
  });

  it("says Unknown for each value the build did not stamp, and shows no source without one", async () => {
    render(<AboutRows read={async () => ({ ...stamped, commit: null, build: null, x_app_version: null, license: null, repository: null })} page={null} />);
    expect(await screen.findByText("Build Unknown, commit Unknown")).toBeTruthy();
    expect(screen.getAllByText("Unknown")).toHaveLength(2);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says when this window was built apart from the daemon that answers, and marks a commit with changes", async () => {
    render(<AboutRows read={async () => ({ ...stamped, dirty: true })} page={{ ...stamped, commit: "fedcba9876543210fedcba9876543210fedcba98", build: "68" }} />);
    expect(await screen.findByText("Build 70, commit abc1234 with changes")).toBeTruthy();
    screen.getByText("This window was built from build 68, commit fedcba9; reload it to match.");
  });

  it("says so when the build cannot be asked", async () => {
    render(<AboutRows read={async () => Promise.reject(new Error("offline"))} page={null} />);
    expect(await screen.findByText("Could not ask which build answers.")).toBeTruthy();
  });
});
