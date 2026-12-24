#!/usr/bin/env bash
# Fails when a release pull request in the merge queue does not raise the versions cut_release.sh would raise on the
# main it lands on. A change can land between the cut and the release's merge: a breaking commit then needs a new minor,
# and a change to packages/agent needs the agent package raised, or that change is in no published version.
#
#   scripts/queued_release_check.sh BASE HEAD TITLE
#
# BASE is the commit the queue builds on, HEAD the commit it built, and TITLE the pull request's title. A pull request
# whose title is not `chore(release): ...` passes.
set -euo pipefail

base=${1:?usage: queued_release_check.sh BASE HEAD TITLE}
head=${2:?usage: queued_release_check.sh BASE HEAD TITLE}
title=${3-}
if ! [[ "$title" =~ ^chore\(release\)!?: ]]; then
    echo "Not a release pull request."
    exit 0
fi

# What cut_release.sh says it would raise on BASE, from a checkout of BASE.
folder=$(mktemp -d)
trap 'git worktree remove --force "$folder" >/dev/null 2>&1 || true; rm -rf "$folder"' EXIT
git worktree add --quiet --detach "$folder" "$base"
plan=$(cd "$folder" && scripts/cut_release.sh --print)
app=$(sed -n 's/^X-App: .* -> //p' <<< "$plan")
agent=$(sed -n 's/^Agent package: .* -> //p' <<< "$plan")

# The version a commit's package.json holds.
version_at() {
    git show "$1:$2" | node -e 'let text = ""; process.stdin.on("data", (part) => { text += part; }).on("end", () => console.log(JSON.parse(text).version));'
}

failed=0
if [ -z "$app" ]; then
    echo "::error file=package.json::cut_release.sh finds nothing to release on main, so this release raises nothing it should."
    exit 1
fi
built=$(version_at "$head" package.json)
if [ "$built" != "$app" ]; then
    echo "::error file=package.json::This release makes X-App $built, but on the main it lands on cut_release.sh makes $app. Cut the release again."
    failed=1
else
    echo "package.json: $built, as cut_release.sh makes it"
fi
if [ -n "$agent" ]; then
    built_agent=$(version_at "$head" packages/agent/package.json)
    if [ "$built_agent" != "$agent" ]; then
        echo "::error file=packages/agent/package.json::packages/agent changed since its last raise, so this release must make the agent package $agent, but it makes $built_agent. Cut the release again."
        failed=1
    else
        echo "packages/agent/package.json: $built_agent, as cut_release.sh makes it"
    fi
fi
exit "$failed"
