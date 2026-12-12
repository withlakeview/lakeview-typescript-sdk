#!/usr/bin/env bash
#
# Proves the package as npm would publish it: it packs, it holds the built SDK
# and none of the repo's test or hub files, npm's dry run accepts it, and a
# project that installs the tarball can import and type-check both entry points.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

npm pack --silent --pack-destination "$work" >/dev/null
tarball="$(find "$work" -name '*.tgz')"
listing="$(tar -tzf "$tarball")"

for wanted in package/dist/index.js package/dist/index.d.ts package/dist/node.js package/dist/node.d.ts package/README.md package/LICENSE package/CHANGELOG.md; do
  grep -qx "$wanted" <<<"$listing" || { echo "check-package: $wanted is missing from the package" >&2; exit 1; }
done
unwanted="$(grep -vE '^package/(dist/|README\.md$|LICENSE$|CHANGELOG\.md$|package\.json$)' <<<"$listing" || true)"
if [ -n "$unwanted" ]; then
  echo "check-package: the package holds files it should not:" >&2
  echo "$unwanted" >&2
  exit 1
fi

# Once a version is on npm, the dry run refuses it as already published until
# the next release raises it. That refusal says nothing about the package, so
# it passes here; scripts/release.sh runs the dry run again on the new version.
if ! npm publish --dry-run --loglevel=error >/dev/null 2>"$work/dry-run.log"; then
  grep -q 'cannot publish over the previously published versions' "$work/dry-run.log" || { cat "$work/dry-run.log" >&2; exit 1; }
fi

# A scratch project outside the repo, so nothing resolves from this checkout.
mkdir "$work/app"
cd "$work/app"
cat >package.json <<'JSON'
{ "name": "scratch", "private": true, "type": "module" }
JSON
npm install --silent --no-audit --no-fund --ignore-scripts "$tarball" >/dev/null

cat >run.mjs <<'JS'
import { ApiError, Lakeview, verifyWebhookSignature } from '@withlakeview/sdk';
import { directory, openFile } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({
  token: 't',
  fetch: async () => new Response(JSON.stringify({ errors: [{ code: 'resource_not_found' }] }), { status: 404 }),
});
const error = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
if (!(error instanceof ApiError) || error.kind !== 'resource_not_found') throw new Error('the installed package did not answer as expected');
if ((await verifyWebhookSignature('{}', 'nope', 'secret')) !== false) throw new Error('the webhook check passed a bad signature');
if (typeof directory !== 'function' || typeof openFile !== 'function') throw new Error('the node entry point is incomplete');
JS
node run.mjs

cat >check.ts <<'TS'
import { Lakeview, type ExportDestination, type Video } from '@withlakeview/sdk';
import { directory, openFile } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({ token: 't' });
export const video: Promise<Video> = lakeview.videos.get('vid-1');
export const destination: ExportDestination = directory('./out');
export const upload = async () => lakeview.uploads.start(await openFile('./clip.mp4'));
TS
cat >tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023", "DOM", "DOM.Iterable", "DOM.AsyncIterable"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "types": [],
    "skipLibCheck": false
  },
  "include": ["check.ts"]
}
JSON
"$root/node_modules/.bin/tsc" -p tsconfig.json

size="$(wc -c <"$tarball" | tr -d ' ')"
echo "check-package: ok ($((size / 1024)) kB packed, $(grep -c . <<<"$listing") files)"
