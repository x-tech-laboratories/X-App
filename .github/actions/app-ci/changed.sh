#!/usr/bin/env bash
# Works out what a run has to check, as the step outputs `code` (the build, the tests and the lint) and `nix` (the Nix
# packages), each true or false. A change to docs, Markdown, the licence or Dependabot's settings needs neither, one to
# Nix files no tests, and one to tests or other workflows no Nix build. A change to source alone builds the Nix packages
# only in the merge queue, so a pull request builds them when their own files or the dependencies changed. A push the merge queue made needs neither, as the
# queue checked that very commit. Whatever it cannot work out, such as a manual run, is checked in full.
set -uo pipefail

answer() {
  printf 'code=%s\nnix=%s\n' "$1" "$2" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "::notice::$3"
  exit 0
}

case "${GITHUB_EVENT_NAME:-}" in
  push)
    if [ "${GITHUB_ACTOR:-}" = "github-merge-queue[bot]" ]; then answer false false "The merge queue checked this commit; nothing is checked again."; fi
    answer true true "A push from outside the merge queue is checked in full." ;;
  # The checkout is the merge of the pull request into its base, the first parent.
  pull_request) base="$(git rev-parse -q --verify 'HEAD^2^{commit}' > /dev/null && git rev-parse 'HEAD^1')" ;;
  merge_group)
    base="$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).merge_group.base_sha')"
    git cat-file -e "$base^{commit}" 2> /dev/null || git fetch --quiet --depth=1 origin "$base" ;;
  *) base="" ;;
esac

files="$([ -n "$base" ] && git -c core.quotePath=false diff --name-only --no-renames "$base" HEAD)" || files=""
[ -n "$files" ] || answer true true "What changed is not known, so everything is checked."

code=false
nix=false
while IFS= read -r file; do
  case "$file" in
    docs/* | *.md | LICENSE | .github/dependabot.yml | .github/ISSUE_TEMPLATE/*) ;;
    nix/* | flake.nix | flake.lock) nix=true ;;
    # The CI workflow names the packages the Nix job builds.
    .github/workflows/ci.yml) code=true nix=true ;;
    tests/* | .github/*) code=true ;;
    package.json | package-lock.json | app.json | config/*) code=true nix=true ;;
    *)
      code=true
      [ "$GITHUB_EVENT_NAME" = pull_request ] || nix=true ;;
  esac
done <<< "$files"
answer "$code" "$nix" "Checks what $(wc -l <<< "$files") changed files can affect: build, tests and lint $code, Nix packages $nix."
