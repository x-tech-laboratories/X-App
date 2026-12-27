#!/usr/bin/env bash
# Prints true when a push to main changes what the app ships since its latest release, false when it changes only
# docs, tests, CI, Nix files or Markdown. Nix files reach a host from main and the Nix cache, never from a release: they
# pin only the SDK the APK is built with. Anything else (a tag, a manual run, no release yet, a failed lookup) counts as
# shipping.
set -uo pipefail

if [ "${GITHUB_EVENT_NAME:-}" != push ] || [ "${GITHUB_REF_TYPE:-}" = tag ]; then echo true; exit 0; fi
previous="$(gh release view --repo "$GITHUB_REPOSITORY" --json tagName --jq .tagName 2>/dev/null)"
# A new repository's latest release can be its Nix cache, which is no release of the app.
case "$previous" in v[0-9]*) ;; *) echo true; exit 0 ;; esac
# The compare API lists at most 300 files; a list that long is taken as shipping.
files="$(gh api "repos/$GITHUB_REPOSITORY/compare/$previous...$GITHUB_SHA" --jq '[.files[].filename] | if length >= 300 then error("too many") else .[] end' 2>/dev/null)" \
  || { echo true; exit 0; }
while IFS= read -r file; do
  [ -z "$file" ] && continue
  case "$file" in
    docs/* | tests/* | .github/* | nix/* | *.md) ;;
    *) echo true; exit 0 ;;
  esac
done <<< "$files"
echo false
