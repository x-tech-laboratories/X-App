// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ApiError } from "../src/web/api.ts";
import { Failure, Loaded, use_resource, type Resource } from "../src/web/react/states.tsx";
import { create_watch } from "../src/web/watch.ts";

afterEach(cleanup);

// Draws the resource's status and lets the test read the resource itself.
function Probe({ work, enabled, watch, seen }: { work: () => Promise<string>; enabled?: boolean; watch?: ReturnType<typeof create_watch>; seen: (resource: Resource<string>) => void }) {
  const resource = use_resource(work, [], { enabled, watch });
  seen(resource);
  return <Loaded resource={resource} idle={<p>Type to search</p>}>{(data) => <p>{data}</p>}</Loaded>;
}

async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

describe("use_resource", () => {
  test("starts loading and ends loaded, as before", async () => {
    let latest: Resource<string> | undefined;
    render(<Probe work={() => Promise.resolve("milk")} seen={(resource) => { latest = resource; }} />);

    expect(latest).toMatchObject({ status: "loading", loading: true, data: null });
    await settle();
    expect(latest).toMatchObject({ status: "loaded", loading: false, data: "milk" });
    expect(screen.getByText("milk")).toBeTruthy();
  });

  test("stays idle until enabled, showing the idle slot, and goes back to idle when turned off", async () => {
    const work = vi.fn(() => Promise.resolve("found"));
    let latest: Resource<string> | undefined;
    const { rerender } = render(<Probe work={work} enabled={false} seen={(resource) => { latest = resource; }} />);

    await settle();
    expect(latest).toMatchObject({ status: "idle", loading: false, data: null, error: null });
    expect(screen.getByText("Type to search")).toBeTruthy();
    expect(work).not.toHaveBeenCalled();

    rerender(<Probe work={work} enabled seen={(resource) => { latest = resource; }} />);
    expect(latest?.status).toBe("loading");
    await settle();
    expect(latest).toMatchObject({ status: "loaded", data: "found" });

    rerender(<Probe work={work} enabled={false} seen={(resource) => { latest = resource; }} />);
    expect(latest).toMatchObject({ status: "idle", data: null });
    expect(work).toHaveBeenCalledTimes(1);
  });

  test("fails loudly on a first failure and keeps its data through a quiet one", async () => {
    let answer: Promise<string> = Promise.reject(new Error("down"));
    let latest: Resource<string> | undefined;
    render(<Probe work={() => answer} seen={(resource) => { latest = resource; }} />);

    await settle();
    expect(latest).toMatchObject({ status: "failed", loading: false });
    expect(screen.getByRole("alert").textContent).toContain("down");

    answer = Promise.resolve("up");
    await act(() => latest!.reload());
    answer = Promise.reject(new Error("down again"));
    await act(() => latest!.reload(true));
    expect(latest).toMatchObject({ status: "loaded", data: "up" });
  });

  test("loads again quietly when its watch is bumped", async () => {
    const watch = create_watch();
    let count = 0;
    let latest: Resource<string> | undefined;
    render(<Probe work={() => Promise.resolve(`load ${++count}`)} watch={watch} seen={(resource) => { latest = resource; }} />);

    await settle();
    expect(latest?.data).toBe("load 1");
    act(() => watch.bump());
    expect(latest?.status).toBe("loaded");
    await settle();
    expect(latest?.data).toBe("load 2");
  });

  test("tries a quiet load that failed again until it lands, when it follows a watch", async () => {
    vi.useFakeTimers();
    const watch = create_watch();
    let is_away = false;
    const work = vi.fn(async () => {
      if (is_away) throw new Error("offline");
      return `load ${work.mock.calls.length}`;
    });
    let latest: Resource<string> | undefined;
    const { unmount } = render(<Probe work={work} watch={watch} seen={(resource) => { latest = resource; }} />);
    await settle();
    is_away = true;
    act(() => watch.bump());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(work).toHaveBeenCalledTimes(3);
    expect(latest?.data).toBe("load 1");

    is_away = false;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(latest?.data).toBe("load 4");
    is_away = true;
    act(() => watch.bump());
    await settle();
    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(work).toHaveBeenCalledTimes(5);
    vi.useRealTimers();
  });

  test("does not try a quiet load again that was refused for good", async () => {
    vi.useFakeTimers();
    const watch = create_watch();
    let refusal: ApiError | null = null;
    const work = vi.fn(async () => {
      if (refusal) throw refusal;
      return "load";
    });
    render(<Probe work={work} watch={watch} seen={() => {}} />);
    await settle();
    for (const [status, tries] of [[403, 1], [429, 2]] as const) {
      refusal = new ApiError("refused", status);
      work.mockClear();
      act(() => watch.bump());
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(work).toHaveBeenCalledTimes(tries);
    }
    vi.useRealTimers();
  });

  // A slow server would otherwise get one more request for every change announced while it answered.
  test("folds watch bumps made while a load runs into one more load after it", async () => {
    const watch = create_watch();
    const answers: ((value: string) => void)[] = [];
    let latest: Resource<string> | undefined;
    render(<Probe work={() => new Promise<string>((resolve) => { answers.push(resolve); })} watch={watch} seen={(resource) => { latest = resource; }} />);

    expect(answers).toHaveLength(1);
    act(() => { watch.bump(); watch.bump(); watch.bump(); });
    expect(answers).toHaveLength(1);

    await act(async () => { answers[0]!("first"); });
    expect(latest?.data).toBe("first");
    expect(answers).toHaveLength(2);

    await act(async () => { answers[1]!("second"); });
    expect(latest?.data).toBe("second");
    expect(answers).toHaveLength(2);
  });

  test("says when its data was current: when it landed, or when its load began once a change was heard meanwhile", async () => {
    const watch = create_watch();
    const answers: ((value: string) => void)[] = [];
    let latest: Resource<string> | undefined;
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    render(<Probe work={() => new Promise<string>((resolve) => { answers.push(resolve); })} watch={watch} seen={(resource) => { latest = resource; }} />);
    expect(latest?.current_at).toBeNull();

    now.mockReturnValue(200);
    act(() => watch.bump());
    now.mockReturnValue(300);
    await act(async () => { answers[0]!("before the change"); });
    expect(latest).toMatchObject({ data: "before the change", current_at: 100 });

    now.mockReturnValue(400);
    await act(async () => { answers[1]!("after it"); });
    expect(latest).toMatchObject({ data: "after it", current_at: 400 });
    now.mockRestore();
  });

  test("says its data was current when its load began when it follows no watch", async () => {
    let answer = (_value: string): void => {};
    let latest: Resource<string> | undefined;
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    render(<Probe work={() => new Promise<string>((resolve) => { answer = resolve; })} seen={(resource) => { latest = resource; }} />);

    now.mockReturnValue(200);
    await act(async () => answer("milk"));
    expect(latest).toMatchObject({ data: "milk", current_at: 100 });
    now.mockRestore();
  });

  test("a loud reload while a load runs starts afresh and drops a quiet one owed", async () => {
    const watch = create_watch();
    const answers: ((value: string) => void)[] = [];
    let latest: Resource<string> | undefined;
    render(<Probe work={() => new Promise<string>((resolve) => { answers.push(resolve); })} watch={watch} seen={(resource) => { latest = resource; }} />);

    act(() => watch.bump());
    act(() => { void latest!.reload(); });
    expect(answers).toHaveLength(2);

    await act(async () => { answers[0]!("stale"); answers[1]!("fresh"); });
    expect(latest?.data).toBe("fresh");
    expect(answers).toHaveLength(2);
  });

  test("makes no owed load once the page has gone", async () => {
    const watch = create_watch();
    const answers: ((value: string) => void)[] = [];
    const { unmount } = render(<Probe work={() => new Promise<string>((resolve) => { answers.push(resolve); })} watch={watch} seen={() => {}} />);

    act(() => watch.bump());
    unmount();
    await act(async () => { answers[0]!("late"); });
    expect(answers).toHaveLength(1);
  });
});

describe("Loaded by status", () => {
  const loaded_null: Resource<string | null> = { data: null, error: null, loading: false, status: "loaded", reload: async () => {} };

  test("a load that found nothing shows the children, or the empty slot when given", () => {
    const { rerender } = render(<Loaded resource={loaded_null}>{(data) => <p>{data === null ? "No roots" : data}</p>}</Loaded>);
    expect(screen.getByText("No roots")).toBeTruthy();

    rerender(<Loaded resource={loaded_null} empty={<p>Nothing yet</p>}>{(data) => <p>{data}</p>}</Loaded>);
    expect(screen.getByText("Nothing yet")).toBeTruthy();
  });

  test("a failure shows the error with Retry, and loading a skeleton", () => {
    const { rerender } = render(<Loaded resource={{ ...loaded_null, status: "failed", error: new Error("boom") }}>{(data) => <p>{data}</p>}</Loaded>);
    expect(screen.getByRole("alert").textContent).toContain("boom");

    rerender(<Loaded resource={{ ...loaded_null, status: "loading", loading: true }}>{(data) => <p>{data}</p>}</Loaded>);
    expect(screen.getByLabelText("Loading")).toBeTruthy();
  });
});

describe("Failure", () => {
  test("words a failed call as the rest of an app does, without Electron's wrapping", () => {
    render(<Failure error={new Error("Error invoking remote method 'list': Error: The folder is gone")} retry={() => {}} />);

    expect(screen.getByRole("alert").textContent).toContain("Could not load this: The folder is gone");
  });
});
