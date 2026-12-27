// What a desktop shows when the app's icon is right-clicked: the app's main pages, each opened by one of its own links.

export interface LauncherAction {
  // What it says, such as "History".
  label: string;
  // The page it opens, by its route, such as "history" or "task/new".
  opens: string;
}

// How the desktop entry names it: letters, digits and hyphens, numbered so that they sort as they were given.
export interface NamedLauncherAction extends LauncherAction {
  id: string;
}

export function named_launcher_actions(actions: readonly LauncherAction[]): NamedLauncherAction[] {
  return actions.map(({ label, opens }, index) => {
    // The desktop entry's Exec line gives other characters a meaning of its own.
    if (!/^[a-z0-9/_.~-]+$/i.test(opens)) throw new Error(`The launcher action ${label} opens ${opens}, which is not a route of letters, digits and / _ . ~ -.`);
    return { id: `${index + 1}-${opens.replace(/[^a-z0-9]+/gi, "-")}`, label, opens };
  });
}
