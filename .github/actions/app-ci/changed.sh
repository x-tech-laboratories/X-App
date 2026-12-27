#!/usr/bin/env bash
# Works out what a run has to check, as the step outputs `code` (the build, the tests and the lint), `nix` (the Nix
# packages) and `watched` (whether a changed file matches the regular expression WATCH, when given), each true or false.
# The merge queue does the checking, on the very commit that lands: a pull request before it and the queue's own push after
# it need nothing. In the queue, a change to docs, Markdown, the licence or Dependabot's settings needs neither build nor
# tests, one to Nix files no tests, and one to tests or other workflows no Nix build. Whatever it cannot work out, such as a
# manual run, is checked in full.
set -uo pipefail

answer() {
  printf 'code=%s\nnix=%s\nwatched=%s\n' "$1" "$2" "$3" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "::notice::$4"
  exit 0
}

case "${GITHUB_EVENT_NAME:-}" in
  pull_request) answer false false false "The merge queue checks this pull request; nothing runs before it." ;;
  push)
    if [ "${GITHUB_ACTOR:-}" = "github-merge-queue[bot]" ]; then answer false false false "The merge queue checked this commit; nothing is checked again."; fi
    answer true true true "A push from outside the merge queue is checked in full." ;;
  merge_group)
    base="$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).merge_group.base_sha')"
    git cat-file -e "$base^{commit}" 2> /dev/null || git fetch --quiet --depth=1 origin "$base" ;;
  *) base="" ;;
esac

files="$([ -n "$base" ] && git -c core.quotePath=false diff --name-only --no-renames "$base" HEAD)" || files=""
[ -n "$files" ] || answer true true true "What changed is not known, so everything is checked."

code=false
nix=false
watched=false
if [ -n "${WATCH:-}" ] && grep -qE "$WATCH" <<< "$files"; then watched=true; fi
while IFS= read -r file; do
  case "$file" in
    docs/* | *.md | LICENSE | .github/dependabot.yml | .github/ISSUE_TEMPLATE/*) ;;
    nix/* | flake.nix | flake.lock) nix=true ;;
    # The CI workflow names the packages the Nix job builds.
    .github/workflows/ci.yml) code=true nix=true ;;
    tests/* | .github/*) code=true ;;
    *) code=true nix=true ;;
  esac
done <<< "$files"
answer "$code" "$nix" "$watched" "Checks what $(wc -l <<< "$files") changed files can affect: build, tests and lint $code, Nix packages $nix."
