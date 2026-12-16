import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCase } from './support/conformance.ts';
import { loadCases, nodeWorkspace } from './support/node-workspace.ts';

const cases = loadCases();

test('the hub has cases to run', () => {
  assert.ok(cases.length >= 169, `only ${cases.length} cases were found`);
});

for (const kase of cases) {
  test(kase.id, async () => {
    assert.deepEqual(await runCase(kase, nodeWorkspace), []);
  });
}
