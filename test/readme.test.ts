import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');

// The README shows the client once, in its quick start, and says the later
// snippets use it together with a `videoId`. A snippet that leaves them out
// gets them here, so it is checked as the reader would run it.
function complete(snippet: string): string {
  const lines: string[] = [];
  if (!/import \{[^}]*\bLakeview\b[^}]*\} from '@withlakeview\/sdk'/.test(snippet)) lines.push("import { Lakeview } from '@withlakeview/sdk';");
  if (!/const lakeview =/.test(snippet)) lines.push("const lakeview = new Lakeview({ token: 'token' });");
  lines.push('declare const videoId: string;', 'declare const screeningId: string;');
  return `${lines.join('\n')}\n${snippet}`;
}

test('every TypeScript snippet in the README type-checks against the SDK', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const snippets = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]!);
  assert.ok(snippets.length >= 8, `only ${snippets.length} snippets were found`);

  const folder = join(root, 'test/.readme');
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  try {
    snippets.forEach((snippet, index) => writeFileSync(join(folder, `snippet-${index + 1}.ts`), complete(snippet)));
    writeFileSync(
      join(folder, 'tsconfig.json'),
      JSON.stringify({
        extends: '../../tsconfig.json',
        compilerOptions: {
          noUnusedLocals: false,
          paths: { '@withlakeview/sdk': ['../../src/index.ts'], '@withlakeview/sdk/node': ['../../src/node.ts'] },
        },
        include: ['*.ts'],
      }),
    );
    try {
      execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', folder], { stdio: 'pipe' });
    } catch (error) {
      assert.fail(`README snippets do not compile:\n${(error as { stdout: Buffer }).stdout.toString()}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
