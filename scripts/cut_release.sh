#!/usr/bin/env bash
# Cuts a release: raises the version of X-App, and of the agent package when it changed, from the commits on main since
# each was last raised. A breaking commit (a title with `!`, or `BREAKING CHANGE:` in its body) makes a new minor
# version, anything else a patch. The raise is one commit for a pull request; the Publish workflow publishes it once
# that pull request is on main.
#
#   scripts/cut_release.sh           raises the versions in the working tree
#   scripts/cut_release.sh --print   only says what it would raise
set -euo pipefail

print_only=false
[ "${1:-}" = "--print" ] && print_only=true

# The last commit that changed a package's version line.
last_raise() {
    git log -1 --format=%H -G'^  "version":' -- "$1/package.json"
}

# Whether a commit since $1 that touches $2 is breaking. grep reads to the end (no -q), or git log fails on a closed pipe.
has_breaking() {
    git log --format='%s%n%b' "$1..HEAD" -- "$2" | grep -E '^[a-z]+(\([^)]*\))?!:|^BREAKING CHANGE:' > /dev/null
}

# The version after $1: a new minor when $2 is true, a patch otherwise.
next_version() {
    node -e 'const [major, minor, patch] = process.argv[1].split(".").map(Number); console.log(process.argv[2] === "true" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`);' "$1" "$2"
}

# Says the version $1 (a folder) should get, or nothing when no commit touched $2 since its last raise.
raised_version() {
    local since current breaking=false
    since=$(last_raise "$1")
    [ -z "$(git log --format=%H "$since..HEAD" -- "$2")" ] && return 0
    current=$(node -p "require('./$1/package.json').version")
    has_breaking "$since" "$2" && breaking=true
    next_version "$current" "$breaking"
}

agent=$(raised_version packages/agent packages/agent)
app=$(raised_version . .)

if [ -z "$app" ]; then
    echo "Nothing on main since the last release."
    exit 0
fi
echo "X-App: $(node -p "require('./package.json').version") -> $app"
[ -n "$agent" ] && echo "Agent package: $(node -p "require('./packages/agent/package.json').version") -> $agent"
"$print_only" && exit 0

if [ -n "$agent" ]; then
    (cd packages/agent && npm pkg set "version=$agent")
    npm pkg set "dependencies.@x-tech-laboratories/x-app-agent=$agent"
fi
npm pkg set "version=$app"
npm install --package-lock-only --ignore-scripts > /dev/null
echo "Commit this as 'chore(release): $app' and open a pull request."
