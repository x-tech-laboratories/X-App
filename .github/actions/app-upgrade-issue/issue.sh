#!/usr/bin/env bash
# Opens, updates or closes the app's one "Update to X-App" issue, from what x-app-upgrade says. It stays open while a
# newer X-App is out, and while a file X-App writes for the app is behind the X-App installed, since Dependabot merges an
# update without writing those files.
set -euo pipefail

if ! npx --no-install x-app-upgrade --help > /dev/null 2>&1; then
  echo "::notice::This app's X-App has no x-app-upgrade yet; Dependabot's next X-App update brings it."
  exit 0
fi
folder="$(mktemp -d)"
npx --no-install x-app-upgrade --json > "$folder/upgrade.json"
upgrade() { node -e "const upgrade = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); process.stdout.write(String($1))" "$folder/upgrade.json"; }
from="$(upgrade 'upgrade.from')"
to="$(upgrade 'upgrade.to')"
files="$(upgrade '(upgrade.files ?? []).length')"
open="$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --search 'in:title "Update to X-App"' --json number,title --jq '[.[] | select(.title | startswith("Update to X-App"))][0].number // empty')"
if [ "$from" = "$to" ] && [ "$files" = 0 ]; then
  [ -n "$open" ] && gh issue close "$open" --repo "$GITHUB_REPOSITORY" --comment "X-App $from is the latest; nothing left to update."
  exit 0
fi
{
  echo "This app has X-App $from; the latest is $to. Run \`npx x-app-upgrade\` for the same list, as it stands."
  echo
  npx --no-install x-app-upgrade | tail -n +2
} > "$folder/body.md"
gh label create chore --repo "$GITHUB_REPOSITORY" --color ededed --description "Maintenance users do not see" 2>/dev/null || true
if [ -n "$open" ]; then
  gh issue edit "$open" --repo "$GITHUB_REPOSITORY" --title "Update to X-App $to" --body-file "$folder/body.md"
else
  gh issue create --repo "$GITHUB_REPOSITORY" --title "Update to X-App $to" --label chore --body-file "$folder/body.md"
fi
