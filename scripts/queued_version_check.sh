#!/usr/bin/env bash
# Fails when a pull request in the merge queue raises a version to one that is not above the version on the main it
# lands on. Two pull requests can raise X-App to the same number, each passing against the main it started from; the
# second would then land with the number main already has, and its change would be in no published version.
#
#   scripts/queued_version_check.sh BASE HEAD QUEUED
#
# BASE is the commit the queue builds on, HEAD the commit it built, and QUEUED the pull request's own last commit. A
# pull request that leaves a version as it found it passes, since not every change is released on its own.
set -euo pipefail

base=${1:?usage: queued_version_check.sh BASE HEAD QUEUED}
head=${2:?usage: queued_version_check.sh BASE HEAD QUEUED}
queued=${3:?usage: queued_version_check.sh BASE HEAD QUEUED}
fork=$(git merge-base "$queued" "$base")

# The version a commit's package.json holds, or nothing where the file is missing.
version_at() {
    git show "$1:$2" 2>/dev/null | node -e 'let text = ""; process.stdin.on("data", (part) => { text += part; }).on("end", () => console.log(text ? JSON.parse(text).version ?? "" : ""));'
}

# Whether version $1 is above version $2, comparing each dotted part as a number.
is_above() {
    node -e 'const [a, b] = process.argv.slice(1).map((v) => v.split(/[.-]/).map(Number)); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) process.exit(a[i] > b[i] ? 0 : 1); } process.exit(1);' "$1" "$2"
}

failed=0
for file in packages/agent/package.json package.json; do
    started=$(version_at "$fork" "$file")
    raised=$(version_at "$queued" "$file")
    [ -n "$raised" ] && [ "$raised" != "$started" ] || continue
    landed=$(version_at "$base" "$file")
    built=$(version_at "$head" "$file")
    if [ -n "$landed" ] && ! is_above "$built" "$landed"; then
        echo "::error file=$file::This pull request raises the version from $started to $built, but main is already at $landed. Rebase it and raise the version above $landed."
        failed=1
    else
        echo "$file: $landed on main, $built after this pull request"
    fi
done
exit "$failed"
