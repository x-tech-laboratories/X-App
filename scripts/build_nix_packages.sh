#!/usr/bin/env bash
# Builds the packages of an app's flake for the nix-cache workflow, through failed downloads. A build that fails on a
# download is tried again after growing pauses. When the downloads still fail, the packages are built without the app's
# own cache, so Nix makes the small packages only that cache holds. scripts/fetch_nix_paths.sh runs before either build,
# and stops that build rather than let a package that takes over an hour be compiled.
#
#   FLAKE=nix SYSTEM=x86_64-linux APP_CACHE=URL scripts/build_nix_packages.sh [PACKAGE...]
#
# Without packages it builds all of the flake's. The build's output goes to build.log. It writes these to the file
# $GITHUB_OUTPUT: `targets`, what it builds; `skip=true` when no build ran; `status`, the build's exit status, which
# the script does not exit with, so what did get built can still be published. The tries are set as scripts/retries.sh says.
set -uo pipefail

here=$(dirname "$0")
. "$here/retries.sh"
output() { echo "$1" >> "$GITHUB_OUTPUT"; }

# ── What to build ──

packages=("$@")
if [ ${#packages[@]} -eq 0 ]; then
  with_retries nix eval --raw "./$FLAKE#packages.$SYSTEM" --apply 'packages: toString (builtins.attrNames packages)' || { cat "$log"; exit 1; }
  read -ra packages <<< "$answer"
fi
targets=("${packages[@]/#/./$FLAKE#packages.$SYSTEM.}")
output "targets=${targets[*]}"

with_retries timeout 600 nix build --dry-run "${targets[@]}" || { cat "$log"; exit 1; }
if ! grep -q "will be built" "$log"; then
  echo "Everything is in a cache already."
  output "skip=true"
  exit 0
fi

# ── Building ──

fetch() { "$here/fetch_nix_paths.sh" "${targets[@]}"; }
build() { with_retries nix build -L --keep-going --no-link "${targets[@]}"; }

log=build.log
fetch || { output "skip=true"; exit 1; }
status=0
build || status=$?
if [ "$status" -ne 0 ] && failed_on_network "$log"; then
  echo "::warning::Downloads still fail after $retry_tries tries, so what only the app's own cache holds is built instead."
  caches=$(nix config show substituters | tr ' ' '\n' | grep -vxF -e "$APP_CACHE" -e "$APP_CACHE/" | paste -sd' ')
  # A flake's own settings could name the app's cache again.
  export NIX_CONFIG="substituters = $caches"$'\n'"accept-flake-config = false"
  # When this may not be built, the first build's status stands, and what it finished is published.
  if fetch; then
    status=0
    build || status=$?
  fi
fi
output "status=$status"
if [ "$status" -ne 0 ]; then
  grep -E "error:|FAILED|failed with exit code" "$log" | head -n 60
  tail -n 60 "$log"
fi
exit 0
