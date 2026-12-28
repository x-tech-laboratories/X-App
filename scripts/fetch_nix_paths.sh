#!/usr/bin/env bash
# Fetches everything Nix plans to download for the given installables, before anything is built. When a cache answers once
# that an archive does not exist, `nix build` warns and compiles that path instead, whatever its `fallback` setting: one
# such answer built WPE WebKit from source for 87 minutes. A store path asked for by itself is only ever downloaded. When
# a download keeps failing, the job fails only if one of the packages that take over an hour to build is still missing;
# anything else is left for `nix build` to make.
#
#   scripts/fetch_nix_paths.sh INSTALLABLE...
#
# It also fails when the plan is to build a package that only ever comes from a cache. The tries are set as
# scripts/retries.sh says; FETCH_TIME is the longest a plan or a download may take, in seconds.
set -uo pipefail

[ $# -gt 0 ] || { echo "usage: fetch_nix_paths.sh INSTALLABLE..." >&2; exit 2; }
. "$(dirname "$0")/retries.sh"
log=$(mktemp)
limit=${FETCH_TIME:-300}
heavy='(wpewebkit|webkitgtk|gstreamer|gst-[a-z-]+|electron|electron-unwrapped|nodejs|nodejs-slim)-[0-9]'
# The planned downloads that are still not in the store and take over an hour to build.
missing_heavy() { for path in "${fetched[@]}"; do [ -e "$path" ] || grep -E "^/nix/store/[^-]+-$heavy" <<< "$path"; done; }
from_a_cache='^/nix/store/[^-]+-(wpewebkit|webkitgtk|gstreamer|gst-[a-z-]+|electron|electron-unwrapped|nodejs|nodejs-slim)-[0-9][^/]*[.]drv$'
# An archive or a source of one of those is a download, not a compilation.
archive='[.](tgz|zip|patch|diff|tar[.][a-z0-9]+)'
download="$archive[.]drv$"
webkit='^/nix/store/[^-]+-(wpewebkit|webkitgtk|gstreamer|gst-[a-z-]+)-[0-9]'

for ((try = 1; ; try++)); do
  # A cache's "not here" is not remembered between tries.
  status=0
  timeout "$limit" nix build --dry-run --option narinfo-cache-negative-ttl 0 "$@" > "$log" 2>&1 || status=$?
  plan=$(< "$log")
  if [ "$status" -ne 0 ]; then
    [ "$status" -eq 124 ] || failed_on_network "$log" || { echo "$plan"; exit 1; }
    grep -E "$network_failure" "$log" | sort -u | head -n 5
    if [ "$try" -ge "$retry_tries" ]; then
      echo "::error::The caches did not say what they hold in $retry_tries tries, so nothing is built."
      exit 1
    fi
    pause_after_try "$try"
    continue
  fi
  # The plan's sections, such as "these 921 paths will be fetched (687.2 MiB download):".
  in_section() { awk -v section="$1" '/^[^ ]/ { inside = index($0, section) } inside && /^  [/]/ { print $1 }' <<< "$plan"; }
  # Nix lists a path whose cache gave no answer beside the npm tarballs no cache holds, so only WebKit and GStreamer count there.
  mapfile -t fetched < <(in_section "will be fetched"; in_section "don't know how to build" | grep -E "$webkit" | grep -vE "$archive$")
  compiled=$(in_section "will be built" | grep -E "$from_a_cache" | grep -vE "$download")
  if [ -z "$compiled" ]; then
    if [ ${#fetched[@]} -eq 0 ]; then echo "Every path the caches hold is here."; exit 0; fi
    echo "Try $try: downloading ${#fetched[@]} paths."
    if errors=$(printf '%s\n' "${fetched[@]}" | timeout "$limit" xargs nix-store --option narinfo-cache-negative-ttl 0 --option connect-timeout 15 --option download-attempts 2 --realise --keep-going 2>&1 > /dev/null); then
      echo "Downloaded every path the plan names."
      exit 0
    fi
    grep -E '^(error|warning):' <<< "$errors" | grep -v -- --add-root | sort -u | head -n 20
    if [ -z "$(missing_heavy)" ]; then
      echo "::warning::Some planned downloads failed; none is a package that takes long to build, so the build makes them."
      exit 0
    fi
  fi
  if [ "$try" -ge "$retry_tries" ]; then
    if [ -n "$compiled" ]; then
      echo "::error::No cache has these, and building them takes over an hour, so nothing is built: $(xargs -n1 basename <<< "$compiled" | cut -d- -f2- | paste -sd' ')"
    else
      echo "::error::A cache does not serve these after $retry_tries tries, and building them takes over an hour, so nothing is built: $(missing_heavy | xargs -n1 basename | cut -d- -f2- | paste -sd' ')"
    fi
    exit 1
  fi
  pause_after_try "$try"
done
