#!/usr/bin/env bash
#
# Runs the conformance cases on the runtimes beside Node that the SDK promises
# to work on: Bun, Deno and the Workers runtime (through wrangler). A runtime
# that is not installed fails the run, unless RUNTIMES_OPTIONAL=1 is set.
set -uo pipefail
cd "$(dirname "$0")/.."

failed=0
missing() {
  if [ "${RUNTIMES_OPTIONAL:-0}" = 1 ]; then
    echo "runtimes: $1 is not installed, skipped"
  else
    echo "runtimes: $1 is not installed (set RUNTIMES_OPTIONAL=1 to skip it)" >&2
    failed=1
  fi
}

if command -v bun >/dev/null; then
  echo "runtimes: bun $(bun --version)"
  bun run test/runtimes/conformance.ts || failed=1
else
  missing bun
fi

if command -v deno >/dev/null; then
  echo "runtimes: $(deno --version | head -n1)"
  deno run --allow-all --no-lock test/runtimes/conformance.ts || failed=1
else
  missing deno
fi

if command -v wrangler >/dev/null; then
  echo "runtimes: workers (wrangler $(wrangler --version 2>/dev/null | tail -n1))"
  port=$((20000 + RANDOM % 20000))
  log="$(mktemp)"
  wrangler dev test/runtimes/worker.ts --local --port "$port" --compatibility-date 2026-01-01 --name lakeview-sdk-conformance >"$log" 2>&1 &
  server=$!
  answer=""
  for _ in $(seq 1 60); do
    answer="$(curl -fsS --max-time 60 "http://127.0.0.1:$port/" 2>/dev/null)" && break
    sleep 1
  done
  kill "$server" 2>/dev/null
  wait "$server" 2>/dev/null
  if [ -z "$answer" ]; then
    echo "runtimes: the worker never answered" >&2
    tail -n 20 "$log" >&2
    failed=1
  else
    echo "$answer" | node -e '
      const result = JSON.parse(require("fs").readFileSync(0, "utf8"));
      for (const [id, problems] of Object.entries(result.failures)) console.error(`${id}\n  ${problems.join("\n  ")}`);
      console.log(`conformance: ${result.ran - result.failed} of ${result.ran} cases passed (${result.cases - result.ran} of ${result.cases} need a file system)`);
      process.exit(result.failed > 0 || result.ran < 188 ? 1 : 0);
    ' || failed=1
  fi
  rm -f "$log"
else
  missing wrangler
fi

exit "$failed"
