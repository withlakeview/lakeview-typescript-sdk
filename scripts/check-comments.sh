#!/usr/bin/env bash
#
# Comments and docs here are read by people outside the team. This fails on a
# ticket or pull request number, an em dash, or the name of a private repo in
# any file the repo tracks, apart from the hub's copies.
set -uo pipefail
cd "$(dirname "$0")/.."

found=0
report() {
  if [ -n "$2" ]; then
    echo "check-comments: $1" >&2
    printf '%s\n' "$2" | head -n 20 >&2
    found=1
  fi
}

files="$(git ls-files -- src test scripts README.md AGENTS.md CHANGELOG.md .ai | grep -v '^src/generated/' | grep -v '^scripts/check-comments.sh$')"
[ -n "$files" ] || exit 0

# shellcheck disable=SC2086
report "an em dash; use a comma, a colon or two sentences" "$(grep -n '—' $files)"
# shellcheck disable=SC2086
report "a ticket or pull request number; say the rule itself" "$(grep -nE '(^|[^&[:alnum:]])#[0-9]{2,}\b' $files)"
# shellcheck disable=SC2086
report "the name of a private repo or checkout" "$(grep -nE 'phoenix-lakeview|lakeview-contract|lakeview-workers|/Users/' $files)"

exit "$found"
