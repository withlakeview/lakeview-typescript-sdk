import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { OPS, SHAPES } from '../src/generated/ops.ts';
import type { OperationSpec, Shape } from '../src/wire.ts';
import { all, fakeClient } from './support/fake.ts';

const root = join(import.meta.dirname, '..');
const spec = JSON.parse(readFileSync(join(root, 'openapi/v1.json'), 'utf8'));
const api: { operations: { operation_id: string; resource: string; method: string }[] } = JSON.parse(readFileSync(join(root, 'api.json'), 'utf8'));

test('src/generated is what api.json and package.json produce', () => {
  execFileSync(process.execPath, [join(root, 'scripts/generate.mjs'), '--check'], { stdio: 'pipe' });
});

test('the generator stops when two things it prints would get one name', () => {
  const folder = mkdtempSync(join(tmpdir(), 'lakeview-generate-'));
  /** What the generator says about api.json after `change`. */
  const refusal = (change: (doctored: any) => void): string => {
    const doctored = JSON.parse(readFileSync(join(root, 'api.json'), 'utf8'));
    change(doctored);
    writeFileSync(join(folder, 'api.json'), JSON.stringify(doctored));
    const run = spawnSync(process.execPath, [join(root, 'scripts/generate.mjs'), '--check', `--api=${join(folder, 'api.json')}`], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    return run.stderr;
  };
  const operation = (doctored: any, id: string) => doctored.operations.find((candidate: { operation_id: string }) => candidate.operation_id === id);
  try {
    assert.match(
      refusal((doctored) => doctored.schemas.push({ ...doctored.schemas.find((schema: { name: string }) => schema.name === 'CreateImportData'), name: 'CreateImportRequest' })),
      /the schema CreateImportRequest would be the second thing named CreateImportParams/,
    );
    assert.match(
      refusal((doctored) => operation(doctored, 'v1.videos.index').query.push({ name: 'tags', required: false, kind: 'string' })),
      /the query parameter tags of v1\.videos\.index would be the second thing named tags/,
    );
    assert.match(
      refusal((doctored) => (operation(doctored, 'v1.videos.show').method = 'list')),
      /the method videos\.list of v1\.videos\.\w+ would be the second thing named list/,
    );
    assert.match(
      refusal((doctored) => doctored.schemas.push({ name: 'VideosListData', kind: 'object', fields: [] })),
      /the parameters of v1\.videos\.index would be the second thing named VideosListParams/,
    );
    assert.match(
      refusal((doctored) => doctored.operations.push({ ...operation(doctored, 'v1.videos.show'), operation_id: 'v1.videos-show', method: 'showAgain' })),
      /the operation v1\.videos-show would be the second thing named videosShow/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('every operation in the spec is sent with its method and path', () => {
  const generated = new Map(Object.values<OperationSpec>(OPS).filter((operation) => !operation.dryRun).map((operation) => [operation.id, operation]));
  let count = 0;
  for (const [path, item] of Object.entries<Record<string, { operationId?: string }>>(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!operation.operationId) continue;
      count++;
      const ours = generated.get(operation.operationId);
      assert.ok(ours, `${operation.operationId} has no generated operation`);
      assert.equal(ours.method, method.toUpperCase(), operation.operationId);
      assert.equal(`/v1${ours.path}`, path, operation.operationId);
    }
  }
  assert.equal(count, 132);
  assert.equal(new Set(generated.keys()).size, count);
});

test('every property of every schema in the spec is in its shape', () => {
  const modelName = (name: string): string => name.replace(/Resource$/, '').replace(/(Data|Request)$/, 'Params');
  const fields = (shape: Shape): Record<string, [number, Shape]> => (shape && 'o' in shape ? shape.o : {});
  let checked = 0;
  for (const [name, schema] of Object.entries<{ type?: string; properties?: Record<string, { properties?: object }> }>(spec.components.schemas)) {
    if (schema.type !== 'object' || !schema.properties) continue;
    const properties = schema.properties.id && schema.properties.type ? (schema.properties.attributes?.properties ?? {}) : schema.properties;
    const shape = fields(SHAPES[modelName(name)] ?? null);
    for (const property of Object.keys(properties)) {
      assert.ok(Object.hasOwn(shape, property), `${name}.${property} is not in the generated shape`);
      checked++;
    }
  }
  assert.ok(checked > 400, `only ${checked} properties were checked`);
});

test('the changelog dates the entry of the version in package.json', () => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const headings = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split('\n').filter((line) => line.startsWith(`## [${version}]`));
  assert.equal(headings.length, 1);
  assert.match(headings[0]!, /^## \[[0-9.]+\] - \d{4}-\d{2}-\d{2}$/);
});

test('every error code in the spec has its own kind', async () => {
  const { LakeviewError } = await import('../src/errors.ts');
  const codes: string[] = spec.components.schemas.ApiError.properties.errors.items.properties.code.enum;
  assert.ok(codes.length >= 25);
  for (const code of codes) {
    assert.equal(LakeviewError.fromAnswer(400, { errors: [{ code }] }, null).kind, code);
  }
});

type Schema = {
  $ref?: string;
  anyOf?: Schema[];
  enum?: unknown[];
  const?: unknown;
  type?: string | string[];
  format?: string;
  items?: Schema;
  properties?: Record<string, Schema>;
};

/** What the fake answers put in every field the spec marks as a credential, with `format: password`. */
const CREDENTIAL = 'a-credential';

/** A value that fits a schema, with every property present, so a read of it exercises every field the SDK knows. */
function valueFor(schema: Schema | undefined): unknown {
  if (!schema) return null;
  if (schema.$ref) return valueFor(spec.components.schemas[schema.$ref.split('/').pop()!]);
  if (schema.anyOf) return valueFor(schema.anyOf[0]);
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum.find((value) => value !== null);
  const type = Array.isArray(schema.type) ? schema.type.find((kind) => kind !== 'null') : schema.type;
  if (type === 'string') return schema.format === 'password' ? CREDENTIAL : schema.format === 'date-time' ? '2026-01-01T00:00:00Z' : 'text';
  if (type === 'integer' || type === 'number') return 1;
  if (type === 'boolean') return true;
  if (type === 'array') return schema.items ? [valueFor(schema.items)] : [];
  if (type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, property]) => [key, valueFor(property)]));
  return null;
}

test("every operation sends the spec's request and reads the spec's answer, its dry run included", async () => {
  const withCredential = new Set<string>();
  for (const operation of Object.values<OperationSpec>(OPS)) {
    const row = api.operations.find((candidate) => candidate.operation_id === operation.id)!;
    const responses: Record<string, { content?: Record<string, { schema: Schema }> }> = spec.paths[`/v1${operation.path}`][operation.method.toLowerCase()].responses;
    const answers = (entry: { content?: Record<string, { schema: Schema }> }): Schema[] => {
      const schema = Object.values(entry.content ?? {})[0]?.schema;
      return schema?.anyOf ?? (schema ? [schema] : []);
    };
    const resourceOf = (schema: Schema): Schema | undefined => schema.properties?.data?.items ?? schema.properties?.data;
    const isDryRun = (schema: Schema): boolean => resourceOf(schema)?.$ref?.endsWith('/CostEstimateResource') ?? false;
    let status = '';
    let body: { meta?: Record<string, unknown> } | null = null;
    for (const [code, entry] of Object.entries(responses)) {
      if (!code.startsWith('2') || status) continue;
      if (operation.result === 'none') status = code;
      const schema = answers(entry).find((form) => form.properties?.data && isDryRun(form) === Boolean(operation.dryRun));
      if (schema) [status, body] = [code, valueFor(schema) as { meta?: Record<string, unknown> }];
    }
    assert.notEqual(status, '', `${operation.id} has no answer to read`);
    if (body?.meta && 'next_cursor' in body.meta) body.meta.next_cursor = null;

    const { lakeview: client, sent } = fakeClient([new Response(body === null ? null : JSON.stringify(body), { status: Number(status) })]);
    const resource = (client as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[row.resource]!;
    const method = operation.dryRun ? `${row.method}DryRun` : row.method;
    const ids = [...operation.path.matchAll(/\{\w+\}/g)].map((_, index) => `id-${index + 1}`);
    const params = operation.body === 'multipart' ? new FormData() : operation.body !== undefined || Object.keys(operation.query).length > 0 ? {} : undefined;
    const args = params === undefined ? ids : [...ids, params];

    assert.equal(typeof resource[method], 'function', `lakeview.${row.resource}.${method} (${operation.id}) is missing`);
    const called = resource[method]!(...args) as Promise<unknown> | AsyncIterable<unknown>;
    const result = called instanceof Promise ? await called : await all(called);

    let next = 0;
    const path = `/api/v1${operation.path.replace(/\{\w+\}/g, () => ids[next++]!)}`;
    assert.equal(`${sent[0]!.method} ${sent[0]!.url.pathname}`, `${operation.method} ${path}`, operation.id);
    assert.equal(sent[0]!.headers.get('Prefer'), operation.dryRun ? 'dry-run' : null, operation.id);
    if (operation.result === 'none') assert.equal(result, undefined, operation.id);
    else if (Array.isArray(result)) assert.equal(typeof (result[0] as { id: unknown }).id, 'string', operation.id);
    else assert.equal(typeof (result as { id: unknown }).id, 'string', operation.id);

    // The caller can still read a credential and store it; only printing the answer leaves it out.
    if (JSON.stringify(result ?? null).includes(CREDENTIAL)) withCredential.add(operation.model!);
    assert.ok(!inspect(result, { depth: null }).includes(CREDENTIAL), `${operation.id} prints a credential with its answer`);
  }
  for (const model of ['TestAccount', 'Playback', 'LiveEvent', 'WebhookEndpoint']) assert.ok(withCredential.has(model), `no answer with a ${model} held a credential`);
});
