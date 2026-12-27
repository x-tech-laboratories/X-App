#!/usr/bin/env bash
# Runs the change checks on a pull request in the merge queue, with the title it has now, since a retitle starts no run.
# The commits are checked as the pull request holds them, since the queue's own commit squashes them under GitHub's text;
# everything else is checked on the commit that lands.
#
#   queued_checks.sh COMMAND...
#
# COMMAND is x-app-check by its full path, BASE the commit the queue builds on, HEAD_REF the queue's branch, and
# EXTRA_CHECKS more checks to run, separated by spaces.
set -euo pipefail

number="${HEAD_REF#refs/heads/gh-readonly-queue/*/pr-}"
number="${number%%-*}"
# GitHub fails to answer now and then.
again() { "$@" || { sleep 10; "$@"; } || { sleep 30; "$@"; }; }

names="$("$@" --help | sed -n 's/.*With no checks named it runs: \([^.]*\)[.].*/\1/p' | tr -d ',')"
[ -n "$names" ] || { echo "::error::$* does not say which checks it runs; update @x-tech-laboratories/x-app."; exit 1; }
arguments=(--base "$BASE")
if title="$(again gh api "repos/$GITHUB_REPOSITORY/pulls/$number" --jq .title)"; then
  arguments+=(--title="$title")
else
  echo "::warning::Title check skipped: could not read pull request #$number; the ci job needs permissions pull-requests: read."
fi
read -ra others <<< "$(tr ' ' '\n' <<< "$names ${EXTRA_CHECKS:-}" | grep -vx commits | paste -sd' ')"

status=0
"$@" "${arguments[@]}" "${others[@]}" || status=1
again git fetch --quiet origin "pull/$number/head"
folder="$(mktemp -d)"
git worktree add --quiet --detach "$folder/pull-request" FETCH_HEAD
(cd "$folder/pull-request" && "$@" --base "$BASE" commits) || status=1
git worktree remove --force "$folder/pull-request"
exit "$status"
