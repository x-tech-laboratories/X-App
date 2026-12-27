#!/usr/bin/env bash
# Fetches everything Nix plans to download for the given installables, before anything is built. When a cache answers once
# that an archive does not exist, `nix build` warns and compiles that path instead, whatever its `fallback` setting: one
# such answer built WPE WebKit from source for 87 minutes. A store path asked for by itself is only ever downloaded, so a
# download that keeps failing fails the job here, within minutes.
#
#   scripts/fetch_nix_paths.sh INSTALLABLE...
#
# It also fails when the plan is to build a package that only ever comes from a cache. FETCH_PAUSE is the first pause
# between tries, in seconds.
set -uo pipefail

[ $# -gt 0 ] || { echo "usage: fetch_nix_paths.sh INSTALLABLE..." >&2; exit 2; }
tries=5
pause=${FETCH_PAUSE:-20}
from_a_cache='^/nix/store/[^-]+-(wpewebkit|webkitgtk|gstreamer|gst-[a-z-]+|electron|electron-unwrapped|nodejs|nodejs-slim)-[0-9][^/]*[.]drv$'
# An archive or a source of one of those is a download, not a compilation.
download='[.](tgz|zip|patch|diff|tar[.][a-z0-9]+)[.]drv$'

for ((try = 1; ; try++)); do
  # A cache's "not here" is not remembered between tries.
  plan=$(nix build --dry-run --option narinfo-cache-negative-ttl 0 "$@" 2>&1) || { echo "$plan"; exit 1; }
  # The plan's sections, such as "these 921 paths will be fetched (687.2 MiB download):".
  in_section() { awk -v section="$1" '/^[^ ]/ { inside = index($0, section) } inside && /^  [/]/ { print $1 }' <<< "$plan"; }
  mapfile -t fetched < <(in_section "will be fetched")
  compiled=$(in_section "will be built" | grep -E "$from_a_cache" | grep -vE "$download")
  if [ -z "$compiled" ]; then
    if [ ${#fetched[@]} -eq 0 ]; then echo "Every path the caches hold is here."; exit 0; fi
    echo "Try $try: downloading ${#fetched[@]} paths."
    if errors=$(printf '%s\n' "${fetched[@]}" | xargs nix-store --option narinfo-cache-negative-ttl 0 --realise --keep-going 2>&1 > /dev/null); then
      echo "Downloaded every path the plan names."
      exit 0
    fi
    grep -E '^(error|warning):' <<< "$errors" | grep -v -- --add-root | sort -u | head -n 20
  fi
  if [ "$try" -ge "$tries" ]; then
    if [ -n "$compiled" ]; then
      echo "::error::No cache has these, and building them takes over an hour, so nothing is built: $(xargs -n1 basename <<< "$compiled" | cut -d- -f2- | paste -sd' ')"
    else
      echo "::error::A cache lists paths it does not serve after $tries tries; nothing is built from source instead. Run the job again once the cache answers."
    fi
    exit 1
  fi
  echo "Trying again in $((pause * try)) seconds."
  sleep $((pause * try))
done
