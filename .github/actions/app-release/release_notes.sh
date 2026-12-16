#!/usr/bin/env bash
# Prints Markdown release notes from the Conventional Commits in <from>..<to>, grouped as X-App's own releases are:
# a ! or a BREAKING CHANGE footer is Breaking, a "Deprecated: <what>, use <instead>" line is Deprecated, feat is Added,
# fix is Fixed, and perf and refactor are Changed.
# Usage: release_notes.sh <from-ref or empty> <to-ref>
set -euo pipefail
from="${1:-}"
to="${2:-HEAD}"
range="$to"
[ -n "$from" ] && range="$from..$to"

declare -A sections=([breaking]="" [deprecated]="" [added]="" [fixed]="" [changed]="")
while IFS=$'\x1f' read -r -d $'\x1e' subject body; do
  subject="${subject#$'\n'}"
  if [[ "$subject" =~ ^([a-z]+)(\([^\)]*\))?(!)?:[[:space:]]*(.+)$ ]]; then
    type="${BASH_REMATCH[1]}"
    scope="${BASH_REMATCH[2]}"
    bang="${BASH_REMATCH[3]}"
    text="${BASH_REMATCH[4]}"
    [ -n "$scope" ] && text="**${scope:1:-1}:** $text"
    footer="$(printf '%s\n' "$body" | sed -n 's/^BREAKING[ -]CHANGE:[[:space:]]*//p' | head -n 1)"
    if [ -n "$footer" ]; then
      sections[breaking]+="- $text: $footer"$'\n'
    elif [ -n "$bang" ]; then
      sections[breaking]+="- $text"$'\n'
    fi
    while IFS= read -r deprecated; do
      [ -n "$deprecated" ] && sections[deprecated]+="- $deprecated"$'\n'
    done < <(printf '%s\n' "$body" | sed -n 's/^Deprecated:[[:space:]]*//p')
    case "$type" in
      feat) sections[added]+="- $text"$'\n' ;;
      fix) sections[fixed]+="- $text"$'\n' ;;
      perf | refactor) sections[changed]+="- $text"$'\n' ;;
    esac
  fi
done < <(git log --no-merges --format='%s%x1f%b%x1e' "$range")

out=""
for key in breaking deprecated added fixed changed; do
  [ -z "${sections[$key]}" ] && continue
  case "$key" in
    breaking) title="Breaking" ;;
    deprecated) title="Deprecated" ;;
    added) title="Added" ;;
    fixed) title="Fixed" ;;
    changed) title="Changed" ;;
  esac
  out+="## $title"$'\n\n'"${sections[$key]}"$'\n'
done
printf '%s' "${out:-No user-facing changes.$'\n'}"
