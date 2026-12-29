#!/usr/bin/env bash
# Copies what WPE-Node's and the app's release caches hold for the given installables into $RUNNER_TEMP/nix-cache, which the
# workflows name as a file:// substituter in place of the releases' own addresses. Nix asks a substituter about every path it
# plans, and one question to GitHub that times out fails the whole plan; the folder answers at once. Nix checks the
# signatures of what it takes from the folder as it does for any other cache.
#
#   GH_TOKEN=... GH_REPO=OWNER/NAME [RELEASE_TAG=nix-cache] scripts/copy_release_caches.sh INSTALLABLE...
#
# Only the files the installables' build closure can use are copied. GitHub's API gives the two lists of files and the files
# come from their release addresses, which do not count towards the API's limit of 1000 calls an hour for a repository's
# workflows. A file gets a minute in each try, and a later try asks only for the files still missing. It fails when a list
# or a file does not arrive in all the tries, so a build never makes what a release holds. The tries are set as
# scripts/retries.sh says; FETCH_TIME is the longest the descriptions, and then the archives, of one try may take, in
# seconds. An app whose release does not exist yet has nothing to copy.
set -uo pipefail

[ $# -gt 0 ] || { echo "usage: copy_release_caches.sh INSTALLABLE..." >&2; exit 2; }
. "$(dirname "$0")/retries.sh"
repository=${GH_REPO:?set GH_REPO to the owner/name of the repository whose release holds the cache}
app_release="$repository/releases/tags/${RELEASE_TAG:-nix-cache}"
releases=("WPE-Node/wpe-node/releases/tags/nix-cache" "$app_release")
export folder="$RUNNER_TEMP/nix-cache"
# Nix's daemon would make the folder as root when it is not there.
mkdir -p "$folder"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# ── What the build can use ──

# The hash part of every output path in the build closure, however this Nix writes the paths.
closure_hashes() {
  timeout 600 nix derivation show --recursive "$@" \
    | jq -r '(.derivations // .) | .[] | .outputs[] | .path // empty' | sed 's|.*/||; s|-.*||' | sort -u
}
with_retries closure_hashes "$@" || { cat "$log"; exit 1; }
echo "$answer" > "$work/hashes"

# ── Copying ──

# Writes each release's files to $work/listing, as "name size address".
list_releases() {
  local release
  : > "$work/listing"
  for release in "${releases[@]}"; do
    if ! timeout 60 gh api "repos/$release" --jq '.assets[] | select(.state == "uploaded") | "\(.name) \(.size) \(.browser_download_url)"' > "$work/release" 2> "$work/error"; then
      cat "$work/error" >> "$work/errors"
      # WPE-Node's release is always there, so a "not found" about it is a false answer.
      if [ "$release" != "$app_release" ] || ! grep -q "HTTP 404" "$work/error"; then return 1; fi
      echo "There is no release at $release."
      continue
    fi
    cat "$work/release" >> "$work/listing"
  done
}

# Downloads one listed file, which gets its own name only once it is whole.
download() {
  local name=$1 size=$2 address=$3
  [ ! -e "$folder/$name" ] || return 0
  curl -sSfL --connect-timeout 15 --max-time 60 -o "$folder/$name.part" "$address" || { echo "$name did not arrive." >&2; return 1; }
  [ "$(stat -c %s "$folder/$name.part")" = "$size" ] || { echo "$name did not arrive whole." >&2; return 1; }
  mv "$folder/$name.part" "$folder/$name"
}
export -f download

# Downloads the listed files whose names are in file $1.
download_named() {
  awk 'NR == FNR { wanted[$1]; next } $1 in wanted && !seen[$1]++' "$1" "$work/listing" \
    | timeout "${FETCH_TIME:-300}" xargs -r -P 8 -L 1 bash -c 'download "$@"' download 2>> "$work/errors"
}

copy() {
  local description archive
  : > "$work/errors"
  list_releases || return 1
  sed 's/$/.narinfo/' "$work/hashes" > "$work/descriptions"
  download_named "$work/descriptions" || return 1
  : > "$work/archives"
  for description in "$folder"/*.narinfo; do
    [ -e "$description" ] || continue
    archive=$(sed -n 's/^URL: //p' "$description")
    # Nix may not plan with a path whose archive the release lacks.
    if awk -v name="$archive" '$1 == name { found = 1 } END { exit !found }' "$work/listing"; then echo "$archive" >> "$work/archives"; else rm "$description"; fi
  done
  download_named "$work/archives"
}

for ((try = 1; ; try++)); do
  if copy; then
    echo "Copied $(wc -l < "$work/archives") paths of the release caches, $(du -sh "$folder" | cut -f1)."
    exit 0
  fi
  sort -u "$work/errors" | head -n 20
  if grep -q "HTTP 401" "$work/errors"; then echo "::error::GitHub does not accept the token, so nothing is built."; exit 1; fi
  if [ "$try" -ge "$retry_tries" ]; then
    echo "::error::GitHub did not serve the release caches in $retry_tries tries, so nothing is built."
    exit 1
  fi
  pause_after_try "$try"
done
