#!/usr/bin/env bash
#
# Every check that needs only Node: the generated code matches the spec, the
# types hold, the tests pass (conformance cases and README snippets included),
# and the package builds, packs and installs.
set -euo pipefail
cd "$(dirname "$0")/.."

node scripts/generate.mjs --check
npx tsc -p tsconfig.json
npm test
bash scripts/check-comments.sh
bash scripts/check-package.sh
