#!/usr/bin/env bash
# Publishes what a build made that no cache has yet: every store path in the build closure of the given installables
# (their dependencies and the tools that built them) that exists here, is not a fixed-output download, and is on
# none of cache.nixos.org, WPE-Node's release caches and the release cache TAG. Paths left half-built by a failed or stopped build are simply not there yet, so this publishes
# whatever finished and the next build picks up from it. A cache that does not answer is asked again, and a path
# it never answers about counts as new: at worst it goes up a second time.
#
#   scripts/publish_new_paths.sh TAG INSTALLABLE...
#
# Needs NIX_CACHE_KEY_FILE (see publish_nix_cache.sh). The tries are set as scripts/retries.sh says.
set -euo pipefail

if ! command -v jq >/dev/null; then
    exec nix shell nixpkgs#jq --command "$0" "$@"
fi

. "$(dirname "$0")/retries.sh"
tag=${1:?usage: publish_new_paths.sh TAG INSTALLABLE...}
shift
repository=${GH_REPO:?set GH_REPO to the owner/name of the repository whose release holds the cache}
release_url="https://github.com/$repository/releases/download/$tag"

derivations=$(nix path-info --derivation "$@")
# The outputs of every derivation in the closure that this store has; .drv files themselves are not published.
mapfile -t present < <(nix-store --query --requisites --include-outputs $derivations | grep -v '\.drv$' \
    | while read -r path; do [ -e "$path" ] && echo "$path"; done)
[ ${#present[@]} -gt 0 ] || { echo "nothing built"; exit 0; }

# Fixed-output paths (sources, npm tarballs) can always be downloaded again, so they are left out.
mapfile -t built < <(nix path-info --json --json-format 1 "${present[@]}" | jq -r 'to_entries[] | select(.value.ca == null) | .key')

# Says whether a path is in no cache (new) or a cache gave no answer about it (unanswered).
missing() {
    local hash cache code unanswered=
    hash=$(basename "$1" | cut -d- -f1)
    for cache in https://cache.nixos.org "$release_url" $other_caches; do
        code=$(curl -sIL -o /dev/null -w '%{http_code}' --connect-timeout 15 --max-time 60 "$cache/$hash.narinfo")
        case $code in
            200) return 0 ;;
            404) ;;
            *) unanswered=yes ;;
        esac
    done
    if [ -n "$unanswered" ]; then echo "unanswered $1"; else echo "new $1"; fi
}
export -f missing
# Apps with a WPE-Node window host substitute WPE-Node's builds, which are not published again here.
other_caches="https://github.com/WPE-Node/wpe-node/releases/download/nix-cache https://github.com/WPE-Node/wpe-node/releases/download/nix-cache-armv7l"
export release_url other_caches
new=()
unanswered=("${built[@]}")
for ((try = 1; ${#unanswered[@]} > 0; try++)); do
    results=$(printf '%s\n' "${unanswered[@]}" | xargs -P 16 -I{} bash -c 'missing {}')
    mapfile -t -O ${#new[@]} new < <(sed -n 's/^new //p' <<< "$results")
    mapfile -t unanswered < <(sed -n 's/^unanswered //p' <<< "$results")
    [ ${#unanswered[@]} -gt 0 ] || break
    if [ "$try" -ge "$retry_tries" ]; then
        echo "::warning::A cache did not say in $retry_tries tries whether it has these, so they count as new: ${unanswered[*]}"
        new+=("${unanswered[@]}")
        break
    fi
    pause_after_try "$try"
done

echo "${#present[@]} paths in the build closure here, ${#new[@]} in no cache yet"
[ ${#new[@]} -gt 0 ] || exit 0
exec "$(dirname "$0")/publish_nix_cache.sh" "$tag" "${new[@]}"
