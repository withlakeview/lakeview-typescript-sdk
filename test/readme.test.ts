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
  lines.push('declare const videoId: string;', 'declare const screeningId: string;', 'declare const liveEventId: string;');
  return `${lines.join('\n')}\n${snippet}`;
}

// The agent skill shows the same calls to coding agents, so its snippets are held to the same check.
const documents = [
  { file: 'README.md', least: 8 },
  { file: 'skills/lakeview-typescript-sdk/SKILL.md', least: 8 },
];

for (const { file, least } of documents) test(`every TypeScript snippet in ${file} type-checks against the SDK`, () => {
  const text = readFileSync(join(root, file), 'utf8');
  const snippets = [...text.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]!);
  assert.ok(snippets.length >= least, `only ${snippets.length} snippets were found`);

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
      assert.fail(`${file} snippets do not compile:\n${(error as { stdout: Buffer }).stdout.toString()}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
