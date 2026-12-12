#!/usr/bin/env bash
#
# Release the version in package.json from this machine. Run it from a clean
# checkout of main, after the version and its CHANGELOG.md section have merged.
# Usage: scripts/release.sh [-n]   (-n: check everything and run npm's dry run; nothing is tagged or published)
#
#   1. The tree is clean, HEAD is origin/main, and the version has a dated
#      changelog section and no tag yet.
#   2. scripts/q.sh and scripts/runtimes.sh pass.
#   3. The package is published to npm, and then the tag v<version> is pushed.
#      Run it again after a step failed: a version npm already has is not
#      published again, and a tag that already points at HEAD is kept.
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
grep -qE "^## \[${version//./\\.}\] - [0-9]{4}-[0-9]{2}-[0-9]{2}\$" CHANGELOG.md || die "CHANGELOG.md has no dated section for $version; its heading must read '## [$version] - YYYY-MM-DD'."
if [ -n "$(git tag -l "$tag")" ] && [ "$(git rev-parse "$tag^{commit}")" != "$(git rev-parse HEAD)" ]; then
  die "$tag exists already on another commit; raise the version in package.json first."
fi

bash scripts/q.sh
bash scripts/runtimes.sh

if [ "$dry" = true ]; then
  npm publish --dry-run
  echo "release: dry run of $tag passed; nothing was tagged or published."
  exit 0
fi

read -r -p "release: tag $tag and publish @withlakeview/sdk $version to npm? [y/N] " answer
[ "$answer" = y ] || die "stopped; nothing was tagged or published."

if [ "$(npm view "@withlakeview/sdk@$version" version 2>/dev/null)" = "$version" ]; then
  echo "release: npm already has $version; not published again."
else
  npm publish
fi
[ -n "$(git tag -l "$tag")" ] || git tag "$tag"
LEFTHOOK=0 git push origin "$tag"
gh release view "$tag" >/dev/null 2>&1 || gh release create "$tag" --title "$tag" --notes "See CHANGELOG.md."
echo "release: published @withlakeview/sdk $version and tagged $tag"
