// The example in docs/guides/schema.md, whose test keeps the two the same.

import { define_app } from "../../src/app/manifest.ts";

import { Week } from "./week.tsx";

export default define_app({
  id: "x-chores",
  name: "X-Chores",
  description: "Chores and who does them",
  summary: "Serves X-Chores as a web app and syncs its devices.",
  instructions: "X-Chores holds chores, each in a room. Start with list_chores.",
  data_name: "chores",
  ports: { server: 7850, sync: 27851 },
  server_example: "https://chores.example.org",

  entities: {
    room: {
      label: "Room",
      add_with: ["name"],
      order: "name",
      fields: { name: { type: "text", required: true, title: true, hint: "The room's name." } },
    },
    chore: {
      label: "Chore",
      add_with: ["title"],
      body: "notes",
      order: "due, title",
      fields: {
        title: { type: "text", required: true, title: true, hint: "What to do." },
        room_id: { type: "link", to: "rooms", nullable: true, label: "Room", hint: "The room it is in." },
        effort: { type: "choice", options: ["small", "large"], hint: "How much work it is." },
        due: { type: "date", nullable: true, hint: "The day it is due." },
        done: { type: "boolean", hint: "Whether it is done." },
        notes: { type: "markdown", hint: "How to do it." },
      },
    },
    // Part of its chore: kept in the chore's history and deleted with it.
    step: {
      label: "Step",
      add_with: ["chore_id", "text"],
      part_of: "chore_id",
      fields: {
        chore_id: { type: "link", to: "chores", on_delete: "cascade", label: "Chore", hint: "The chore it is a step of." },
        text: { type: "text", required: true, title: true, hint: "The step." },
      },
    },
  },

  commands: (command) => ({
    finish_chore: command({
      does: "Marks a chore done.",
      takes: { id: "text" },
      run: ({ entities }, { id }) => entities.chore.update(id, { done: true }),
    }),
  }),

  pages: {
    chores: { label: "Chores", shows: "chore" },
    week: { label: "Week", shows: "week", contained: true },
    rooms: { label: "Rooms", shows: "room" },
    history: { label: "History", shows: "history" },
  },

  widgets: {
    due: {
      name: "Due chores",
      shows: "chore",
      fields: ["title", "due"],
      filter: { field: "done", op: "is", value: 0 },
      sort: [{ field: "due" }],
      limit: 8,
      sizes: ["medium", "tall"],
      places: ["sidebar", "home_screen"],
    },
  },

  daemon: {
    schedules: {
      tidy: { cron: "0 3 * * *", run: ({ entities }) => entities.chore.list({ done: 1 }).forEach((chore) => entities.chore.remove(chore.id)) },
    },
    on: {
      "chore.changed": ({ notify }, chore) => {
        if (chore.done) notify({ kind: "chore_done", key: chore.id, title: "Chore done", body: chore.title, url: "" });
      },
    },
  },

  web: {
    views: { week: ({ commands }) => <Week load={commands.list_chores} finish={commands.finish_chore} /> },
    shortcuts: { "mod+n": ({ open }) => open("chores") },
  },

  dev: { seed: ({ commands }) => void commands.add_chore("Water the plants") },
});
