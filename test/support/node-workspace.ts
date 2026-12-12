import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { directory, openFile } from '../../src/node.ts';
import type { Case, Workspace } from './conformance.ts';

const casesDir = join(import.meta.dirname, '../../conformance/cases');

export function loadCases(): Case[] {
  return readdirSync(casesDir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .flatMap((file) => JSON.parse(readFileSync(join(casesDir, file), 'utf8')) as Case[]);
}

async function filesUnder(folder: string, base = folder): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) Object.assign(found, await filesUnder(path, base));
    else found[relative(base, path).split(sep).join('/')] = await readFile(path, 'utf8');
  }
  return found;
}

/** A new folder on disk with `in/` and `out/`, as the case format asks for. */
export async function nodeWorkspace(files: Record<string, string>): Promise<Workspace> {
  const root = await mkdtemp(join(tmpdir(), 'lakeview-conformance-'));
  await mkdir(join(root, 'in'));
  await mkdir(join(root, 'out'));
  for (const [name, content] of Object.entries(files)) await writeFile(join(root, 'in', name), content);

  return {
    open: (name) => openFile(join(root, 'in', name)),
    destination: directory(join(root, 'out')),
    async written() {
      const beside = (await readdir(root)).filter((name) => name !== 'in' && name !== 'out');
      if (beside.length > 0) throw new Error(`the call wrote outside in/ and out/: ${beside.join(', ')}`);
      return filesUnder(join(root, 'out'));
    },
    remove: () => rm(root, { recursive: true, force: true }),
  };
}
