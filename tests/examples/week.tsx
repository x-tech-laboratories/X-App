// A view for the guide's example app, chores.tsx.

export interface WeekProps {
  load: () => Promise<{ id: string; title: string; due: string | null }[]>;
  finish: (chore: { id: string }) => Promise<unknown>;
}

export function Week({ load, finish }: WeekProps) {
  return <button type="button" onClick={async () => Promise.all((await load()).map(({ id }) => finish({ id })))}>Finish all</button>;
}
