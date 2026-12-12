#!/usr/bin/env bash
#
# Release the version in package.json from this machine. Run it from a clean
# checkout of main, after the version and its CHANGELOG.md section have merged.
# Usage: scripts/release.sh [-n]   (-n: check everything and run npm's dry run; nothing is tagged or published)
#
#   1. The tree is clean, HEAD is origin/main, and the version has a changelog
#      section and no tag yet.
#   2. scripts/q.sh and scripts/runtimes.sh pass.
#   3. The package is published to npm, and then the tag v<version> is pushed.
#      Publishing comes first: when it fails, nothing is tagged and the script
#      can simply be run again.
#
# An npm version can be removed only for a short time after it is published, so
# step 3 asks before it runs.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
die() { echo "release: $*" >&2; exit 1; }

dry=false
[ "${1:-}" != -n ] || dry=true

git fetch -q origin main --tags
[ -z "$(git status --porcelain)" ] || die "the tree is dirty; release from a clean checkout of main."
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "HEAD is not origin/main; check out origin/main first."

version="$(node -p "require('./package.json').version")"
tag="v$version"
grep -q "^## $version\$" CHANGELOG.md || die "CHANGELOG.md has no section for $version."
[ -z "$(git tag -l "$tag")" ] || die "$tag exists already; raise the version in package.json first."

bash scripts/q.sh
bash scripts/runtimes.sh

if [ "$dry" = true ]; then
  npm publish --dry-run
  echo "release: dry run of $tag passed; nothing was tagged or published."
  exit 0
fi

read -r -p "release: tag $tag and publish @withlakeview/sdk $version to npm? [y/N] " answer
[ "$answer" = y ] || die "stopped; nothing was tagged or published."

npm publish
git tag "$tag"
LEFTHOOK=0 git push origin "$tag"
gh release create "$tag" --title "$tag" --notes "See CHANGELOG.md."
echo "release: published @withlakeview/sdk $version and tagged $tag"
