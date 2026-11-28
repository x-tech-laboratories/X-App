// The size a desktop app's first window opens at, worked out from the screen.

// Most of the screen's free area: room for a sidebar, a page and a side pane on a large screen, never past the screen.
// Hand it to `run_desktop` as `default_size`; once moved or resized, the window keeps where it was left.
export function fit_window_size(work_area: { width: number; height: number }): { width: number; height: number } {
  const within = (share: number, total: number, least: number, most: number) => Math.min(total, Math.max(least, Math.min(most, Math.round(total * share))));
  return { width: within(0.85, work_area.width, 960, 1800), height: within(0.88, work_area.height, 640, 1200) };
}
