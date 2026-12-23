// The emulator test app's own daemon: a small app with one table of notes, run with X-App's run_daemon, which on the
// phone starts it behind the token front (app/phone_daemon_run). x-app-android bundles this file into the app; like the page, it takes X-App from this checkout.
import { run_daemon } from "../../../../../src/app/daemon.ts";

import { test_app } from "../test_app.ts";

await run_daemon(test_app);
