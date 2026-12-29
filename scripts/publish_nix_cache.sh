#!/usr/bin/env bash
# Publishes built Nix store paths as a binary cache on a GitHub Release, for the X-apps no public cache builds. Taken
# from X-DE's script of the same name, which took it from WPE-Node's.
#
#   scripts/publish_nix_cache.sh TAG STORE_PATH...
#
# Each path (not its dependencies, which come from cache.nixos.org) is signed with the key in $NIX_CACHE_KEY_FILE and
# uploaded to the release TAG as <file hash>.nar.zst and <hash>.narinfo, with one nix-cache-info. Archives are named by
# their own hash, as cache.nixos.org's are, so two jobs publishing the same path at once can never leave a narinfo
# naming the other job's archive. The release's download URL,
# https://github.com/<repo>/releases/download/<TAG>, is then a substituter. Nix's own file:// cache cannot take a path
# without its dependencies, so the archive and narinfo are written here from what `nix path-info` reports, and the
# signature is Nix's own (`nix store sign`, which needs this user to be a trusted Nix user). Release assets cannot sit
# in folders, so each narinfo names its archive with no nar/ prefix; the URL is not part of what the signature covers.
# A RUN_DRY=1 run writes the files to $RUN_DRY_DIR (default ./nix-cache) and uploads nothing.
set -euo pipefail

# jq and zstd come from nixpkgs when the system lacks them.
if ! command -v jq >/dev/null || ! command -v zstd >/dev/null; then
    exec nix shell nixpkgs#jq nixpkgs#zstd --command "$0" "$@"
fi

tag=${1:?usage: publish_nix_cache.sh TAG STORE_PATH...}
shift
[ $# -gt 0 ] || { echo "no store paths given" >&2; exit 2; }
key_file=${NIX_CACHE_KEY_FILE:?set NIX_CACHE_KEY_FILE to the secret signing key}
repository=${GH_REPO:?set GH_REPO to the owner/name of the repository whose release holds the cache}
key_name=$(cut -d: -f1 "$key_file")

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for given in "$@"; do
    path=$(readlink -f -- "$given")
    hash=$(basename "$path" | cut -d- -f1)

    nix store sign --key-file "$key_file" "$path"
    nix store dump-path "$path" | zstd -T0 -q -"${NIX_CACHE_ZSTD_LEVEL:-19}" > "$work/archive.nar.zst"

    info=$(nix path-info --json --json-format 1 --sigs "$path")
    nar_hash=$(nix hash convert --to nix32 "$(jq -r '.[].narHash' <<< "$info")")
    file_hash=$(nix hash file --type sha256 --base32 "$work/archive.nar.zst")
    mv "$work/archive.nar.zst" "$work/$file_hash.nar.zst"
    {
        echo "StorePath: $path"
        echo "URL: $file_hash.nar.zst"
        echo "Compression: zstd"
        echo "FileHash: sha256:$file_hash"
        echo "FileSize: $(stat -c %s "$work/$file_hash.nar.zst")"
        echo "NarHash: sha256:$nar_hash"
        jq -r '.[] | "NarSize: \(.narSize)",
                     "References: \(.references | map(split("/")[-1]) | sort | join(" "))",
                     (if .deriver then "Deriver: \(.deriver | split("/")[-1])" else empty end)' <<< "$info"
        jq -r --arg key "$key_name:" '.[].signatures[] | select(startswith($key)) | "Sig: \(.)"' <<< "$info"
    } > "$work/$hash.narinfo"
    grep -q "^Sig: $key_name:" "$work/$hash.narinfo" || { echo "$path was not signed with $key_name" >&2; exit 1; }
    echo "$path -> $file_hash.nar.zst ($(du -h --apparent-size "$work/$file_hash.nar.zst" | cut -f1))"
done
printf 'StoreDir: /nix/store\nWantMassQuery: 1\nPriority: 50\n' > "$work/nix-cache-info"

if [ -n "${RUN_DRY:-}" ]; then
    mkdir -p "${RUN_DRY_DIR:-nix-cache}"
    cp "$work"/* "${RUN_DRY_DIR:-nix-cache}/"
    echo "dry run: files in ${RUN_DRY_DIR:-nix-cache}, nothing uploaded"
    exit 0
fi

# Tries a GitHub call again after a wait, since GitHub limits uploads and at times does not answer, unless it refuses the token.
keep_trying() {
    local attempt
    for attempt in 1 2 3 4 5 6 7 8; do
        "$@" 2> "$work/errors" && return 0
        cat "$work/errors" >&2
        ! grep -qE "HTTP 401|401 Unauthorized" "$work/errors" || return 1
        echo "$1 failed (attempt $attempt), waiting" >&2
        sleep $((attempt * ${PUBLISH_PAUSE:-60}))
    done
    return 1
}
# Creates the release only when GitHub says there is none; another system's job may have created it first.
have_release() {
    local answer
    answer=$(gh release view "$tag" --repo "$repository" 2>&1) && return 0
    echo "$answer" >&2
    [[ $answer == *"release not found"* ]] || return 1
    gh release create "$tag" --repo "$repository" --latest=false --title "Nix binary cache: $tag" \
        --notes "Signed Nix substitutes for packages no public cache builds. Use https://github.com/$repository/releases/download/$tag as a substituter, with the public key in the flake's nixConfig."
}
# Uploads the narinfos and what the release lacks, since --clobber deletes a file others may be reading before it uploads it again.
upload() {
    local present file wanted=()
    present=$(gh release view "$tag" --repo "$repository" --json assets --jq '.assets[] | select(.state == "uploaded") | .name') || return 1
    for file in "$@"; do
        if [[ $file == *.narinfo ]] || ! grep -qxF "$(basename "$file")" <<< "$present"; then wanted+=("$file"); fi
    done
    [ ${#wanted[@]} -eq 0 ] || gh release upload "$tag" --repo "$repository" --clobber "${wanted[@]}"
}
keep_trying have_release
# Uploads files in small groups, to stay within GitHub's limits.
in_groups() {
    local group=()
    for file in "$@"; do
        group+=("$file")
        if [ ${#group[@]} -ge 20 ]; then keep_trying upload "${group[@]}"; group=(); sleep 15; fi
    done
    [ ${#group[@]} -eq 0 ] || keep_trying upload "${group[@]}"
}
# Archives go up before the narinfos that name them, so a reader never finds a narinfo whose archive is missing.
in_groups "$work"/*.nar.zst
in_groups "$work"/*.narinfo "$work/nix-cache-info"
echo "published to https://github.com/$repository/releases/download/$tag"
