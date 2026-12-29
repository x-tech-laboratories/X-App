#!/usr/bin/env bash
# Builds the packages of an app's flake for the nix-cache workflow, through failed downloads. A build that fails on a
# download is tried again after growing pauses. What the release caches hold is copied to the runner before anything is
# planned (scripts/copy_release_caches.sh), and scripts/fetch_nix_paths.sh runs before the build. Both stop the job rather
# than let a package that takes over an hour be compiled.
#
#   FLAKE=nix SYSTEM=x86_64-linux scripts/build_nix_packages.sh [PACKAGE...]
#
# Without packages it builds all of the flake's. The build's output goes to build.log. It writes these to the file
# $GITHUB_OUTPUT: `targets`, what it builds; `skip=true` when no build ran; `status`, the build's exit status, which
# the script does not exit with, so what did get built can still be published. It needs what scripts/copy_release_caches.sh
# needs, and the tries are set as scripts/retries.sh says.
set -uo pipefail

here=$(dirname "$0")
. "$here/retries.sh"
output() { echo "$1" >> "$GITHUB_OUTPUT"; }

# ── What to build ──

# Nix's daemon would make the folder of the copied caches as root when it is not there.
mkdir -p "$RUNNER_TEMP/nix-cache"
packages=("$@")
if [ ${#packages[@]} -eq 0 ]; then
  with_retries nix eval --raw "./$FLAKE#packages.$SYSTEM" --apply 'packages: toString (builtins.attrNames packages)' || { cat "$log"; exit 1; }
  read -ra packages <<< "$answer"
fi
targets=("${packages[@]/#/./$FLAKE#packages.$SYSTEM.}")
output "targets=${targets[*]}"

"$here/copy_release_caches.sh" "${targets[@]}" || { output "skip=true"; exit 1; }
with_retries timeout 600 nix build --dry-run "${targets[@]}" || { cat "$log"; exit 1; }
if ! grep -q "will be built" "$log"; then
  echo "Everything is in a cache already."
  output "skip=true"
  exit 0
fi

# ── Building ──

"$here/fetch_nix_paths.sh" "${targets[@]}" || { output "skip=true"; exit 1; }
log=build.log
status=0
with_retries nix build -L --keep-going --no-link "${targets[@]}" || status=$?
output "status=$status"
if [ "$status" -ne 0 ]; then
  grep -E "error:|FAILED|failed with exit code" "$log" | head -n 60
  tail -n 60 "$log"
fi
exit 0
