#!/usr/bin/env bash
# Works out what a run has to check, as the step outputs `code` (the build, the tests and the lint), `nix` (the Nix
# packages) and `watched` (whether a changed file matches the regular expression WATCH, when given), each true or false.
# A run checks the commits a push brought to main. A change to docs, Markdown or the licence needs neither build nor
# tests, one to Nix files no tests, and one to tests or other workflows no Nix build. Whatever it cannot work out, such
# as a manual run or the first push of a branch, is checked in full.
set -uo pipefail

answer() {
  printf 'code=%s\nnix=%s\nwatched=%s\n' "$1" "$2" "$3" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "::notice::$4"
  exit 0
}

base=""
if [ "${GITHUB_EVENT_NAME:-}" = push ]; then
  base="$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).before || ""')"
  case "$base" in *[!0]*) git cat-file -e "$base^{commit}" 2> /dev/null || git fetch --quiet --depth=1 origin "$base" 2> /dev/null || base="" ;; *) base="" ;; esac
fi

files="$([ -n "$base" ] && git -c core.quotePath=false diff --name-only --no-renames "$base" HEAD)" || files=""
[ -n "$files" ] || answer true true true "What changed is not known, so everything is checked."

code=false
nix=false
watched=false
if [ -n "${WATCH:-}" ] && grep -qE "$WATCH" <<< "$files"; then watched=true; fi
while IFS= read -r file; do
  case "$file" in
    docs/* | *.md | LICENSE | .github/ISSUE_TEMPLATE/*) ;;
    nix/* | flake.nix | flake.lock) nix=true ;;
    # The CI workflow names the packages the Nix job builds.
    .github/workflows/ci.yml) code=true nix=true ;;
    tests/* | .github/*) code=true ;;
    *) code=true nix=true ;;
  esac
done <<< "$files"
answer "$code" "$nix" "$watched" "Checks what $(wc -l <<< "$files") changed files can affect: build, tests and lint $code, Nix packages $nix."
