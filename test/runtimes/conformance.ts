// Runs every conformance case outside the test runner, so the same file works
// under Node, Bun and Deno: `node|bun|deno run -A test/runtimes/conformance.ts`.
import { runCase } from '../support/conformance.ts';
import { loadCases, nodeWorkspace } from '../support/node-workspace.ts';

const cases = loadCases();
let failed = 0;
for (const kase of cases) {
  const problems = await runCase(kase, nodeWorkspace);
  if (problems.length > 0) {
    failed++;
    console.error(`${kase.id}\n  ${problems.join('\n  ')}`);
  }
}
console.log(`conformance: ${cases.length - failed} of ${cases.length} cases passed`);
process.exit(failed > 0 || cases.length < 189 ? 1 : 0);
