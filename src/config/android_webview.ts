// The oldest Android System WebView the phone's page runs on, and the page Capacitor shows instead on an older one.

// ── The version ──────────────────────────────────────────────────────────────

// The Chrome version the phone's page is built for, and the lowest one Capacitor opens it on.
export const min_webview_version = 111;

// ── The error page ───────────────────────────────────────────────────────────

// Its file in the phone's web folder, which Capacitor's server.errorPath names.
export const webview_error_file = "cannot_open.html";

// Capacitor also shows this page when the app's own page fails to load, so its words fit both; its styles are ones a Chrome 60 WebView draws.
export function webview_error_page(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>The app could not open</title>
    <style>
      body { margin: 0; padding: 48px 24px; background: #f1f5f9; color: #0f172a; font: 16px/1.5 sans-serif; }
      main { max-width: 480px; margin: 0 auto; }
      h1 { margin: 0 0 16px; font-size: 22px; line-height: 1.3; }
      p { margin: 0 0 16px; }
      @media (prefers-color-scheme: dark) {
        body { background: #060b14; color: #f8fafc; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>The app could not open</h1>
      <p>It needs Android System WebView ${min_webview_version} or newer, the part of Android that shows its pages. The one on this phone may be too old.</p>
      <p>Update "Android System WebView" in your app store, or "Chrome" if it is not listed there, then open the app again.</p>
      <p>If it is already up to date, close the app and open it again.</p>
    </main>
  </body>
</html>
`;
}
