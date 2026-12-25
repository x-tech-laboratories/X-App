#!/usr/bin/env bash
# Prints the Markdown section of a release's notes that adds the app in <owner>/<name> to Obtainium.
# It uses Obtainium's redirect page, since GitHub drops links with the obtainium:// scheme.
# Usage: obtainium_notes.sh <owner>/<name>
set -euo pipefail
link="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/$1"
cat <<EOF
## Android

<a href="$link"><img alt="Get it on Obtainium" src="https://x-tech-laboratories.github.io/obtainium.png" height="48"></a>

[Add it to Obtainium]($link) to install it and get each release as an update.
EOF
