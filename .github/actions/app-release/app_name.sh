#!/usr/bin/env bash
# Prints the app's name for its release's title, read in the current folder: from capacitor.config.json, or from the
# committed app.json where that file is generated and so missing in a checkout, or else the package's name.
set -uo pipefail

name="$(jq -r '.appName // empty' capacitor.config.json 2>/dev/null)"
[ -n "$name" ] || name="$(jq -r '.display_name // empty' app.json 2>/dev/null)"
[ -n "$name" ] || name="$(jq -r .name package.json)"
printf '%s\n' "$name"
