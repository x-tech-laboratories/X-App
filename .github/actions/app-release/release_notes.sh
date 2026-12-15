#!/usr/bin/env bash
# Prints Markdown release notes from the Conventional Commit subjects in <from>..<to>, grouped by type.
# Usage: release_notes.sh <from-ref or empty> <to-ref>
set -euo pipefail
from="${1:-}"
to="${2:-HEAD}"
range="$to"
[ -n "$from" ] && range="$from..$to"

declare -A sections=([breaking]="" [added]="" [fixed]="" [changed]="")
while IFS= read -r subject; do
  if [[ "$subject" =~ ^([a-z]+)(\([^\)]*\))?(!)?:[[:space:]]*(.+)$ ]]; then
    type="${BASH_REMATCH[1]}"
    scope="${BASH_REMATCH[2]}"
    bang="${BASH_REMATCH[3]}"
    text="${BASH_REMATCH[4]}"
    [ -n "$scope" ] && text="**${scope:1:-1}:** $text"
    line="- $text"$'\n'
    if [ -n "$bang" ]; then sections[breaking]+="$line"; fi
    case "$type" in
      feat) sections[added]+="$line" ;;
      fix) sections[fixed]+="$line" ;;
      perf | refactor) sections[changed]+="$line" ;;
    esac
  fi
done < <(git log --no-merges --format=%s "$range")

out=""
for key in breaking added fixed changed; do
  [ -z "${sections[$key]}" ] && continue
  case "$key" in
    breaking) title="Breaking" ;;
    added) title="Added" ;;
    fixed) title="Fixed" ;;
    changed) title="Changed" ;;
  esac
  out+="## $title"$'\n\n'"${sections[$key]}"$'\n'
done
printf '%s' "${out:-No user-facing changes.$'\n'}"
