import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { OPS, SHAPES } from '../src/generated/ops.ts';
import { Lakeview } from '../src/index.ts';
import type { OperationSpec, Shape } from '../src/wire.ts';
import { fakeClient } from './support/fake.ts';

const root = join(import.meta.dirname, '..');
const spec = JSON.parse(readFileSync(join(root, 'openapi/v1.json'), 'utf8'));
const names: { operation_id: string; http_method: string; path: string; resource: string; method: string; also: string[] }[] = JSON.parse(
  readFileSync(join(root, 'names.json'), 'utf8'),
);
const lakeview = new Lakeview() as unknown as Record<string, Record<string, unknown>>;

test('src/generated is what api.json and package.json produce', () => {
  execFileSync(process.execPath, [join(root, 'scripts/generate.mjs'), '--check'], { stdio: 'pipe' });
});

test('every operation in the spec is sent with its method and path', () => {
  const generated = new Map(Object.values(OPS).map((operation) => [operation.id, operation]));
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
  assert.equal(count, 122);
  assert.equal(generated.size, count);
});

test('every name in names.json is a method on the client', () => {
  for (const row of names) {
    for (const name of [`${row.resource}.${row.method}`, ...row.also]) {
      const [resource, method] = name.split('.') as [string, string];
      assert.equal(typeof lakeview[resource]?.[method], 'function', `lakeview.${name} (${row.operation_id}) is missing`);
    }
  }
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

test('include is taken only by the two reads every Lakeview SDK offers it on', () => {
  const taking = Object.values<OperationSpec>(OPS).filter((operation) => Object.hasOwn(operation.query, 'include'));
  assert.deepEqual(taking.map((operation) => operation.id).sort(), ['v1.folders.show', 'v1.videos.show']);
});

test('the changelog dates the entry of the version in package.json', () => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const headings = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split('\n').filter((line) => line.startsWith(`## [${version}]`));
  assert.equal(headings.length, 1);
  assert.match(headings[0]!, /^## \[[0-9.]+\] - \d{4}-\d{2}-\d{2}$/);
});

test('every error code in the spec has its own kind', async () => {
  const { ApiError } = await import('../src/errors.ts');
  const codes: string[] = spec.components.schemas.ApiError.properties.errors.items.properties.code.enum;
  assert.ok(codes.length >= 25);
  for (const code of codes) {
    assert.equal(new ApiError(400, { errors: [{ code }] }, null, 't').kind, code);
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

/** A value that fits a schema, with every property present, so a read of it exercises every field the SDK knows. */
function valueFor(schema: Schema | undefined): unknown {
  if (!schema) return null;
  if (schema.$ref) return valueFor(spec.components.schemas[schema.$ref.split('/').pop()!]);
  if (schema.anyOf) return valueFor(schema.anyOf[0]);
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum.find((value) => value !== null);
  const type = Array.isArray(schema.type) ? schema.type.find((kind) => kind !== 'null') : schema.type;
  if (type === 'string') return schema.format === 'date-time' ? '2026-01-01T00:00:00Z' : 'text';
  if (type === 'integer' || type === 'number') return 1;
  if (type === 'boolean') return true;
  if (type === 'array') return schema.items ? [valueFor(schema.items)] : [];
  if (type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, property]) => [key, valueFor(property)]));
  return null;
}

test("every operation sends the spec's request and reads the spec's answer", async () => {
  const pascal = (name: string): string => name.replace(/^./, (char) => char.toUpperCase());
  for (const [key, operation] of Object.entries<OperationSpec>(OPS)) {
    const row = names.find((candidate) => candidate.operation_id === operation.id)!;
    const responses: Record<string, { content?: Record<string, { schema: Schema }> }> = spec.paths[`/v1${operation.path}`][operation.method.toLowerCase()].responses;
    // Of an answer that comes in several forms, the one with the most keys, so its `meta` is read too.
    const fullest = (schema: Schema | undefined): Schema | undefined =>
      schema?.anyOf ? schema.anyOf.reduce((most, form) => (Object.keys(form.properties ?? {}).length > Object.keys(most.properties ?? {}).length ? form : most)) : schema;
    const answer = (entry: { content?: Record<string, { schema: Schema }> }): Schema | undefined => fullest(Object.values(entry.content ?? {})[0]?.schema);
    const [status, response] = Object.entries(responses).find(([code, entry]) => code.startsWith('2') && (operation.result === 'none' || answer(entry)?.properties?.data || operation.result === 'document'))!;
    const body = valueFor(answer(response)) as { meta?: Record<string, unknown> } | null;
    if (body?.meta && 'next_cursor' in body.meta) body.meta.next_cursor = null;

    const { lakeview: client, sent } = fakeClient([new Response(body === null ? null : JSON.stringify(body), { status: Number(status) })]);
    const resource = (client as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[row.resource]!;
    const method = resource[row.method] && !resource[`op${pascal(key)}`] ? row.method : `op${pascal(key)}`;
    const ids = [...operation.path.matchAll(/\{\w+\}/g)].map((_, index) => `id-${index + 1}`);
    const params = operation.body === 'multipart' ? new FormData() : operation.body !== undefined || Object.keys(operation.query).length > 0 ? {} : undefined;
    const args = params === undefined ? ids : [...ids, params];

    const called = resource[method]!(...args) as Promise<unknown> | { toArray(): Promise<unknown[]> };
    const result = 'toArray' in called ? await called.toArray() : await called;

    let next = 0;
    const path = `/api/v1${operation.path.replace(/\{\w+\}/g, () => ids[next++]!)}`;
    assert.equal(`${sent[0]!.method} ${sent[0]!.url.pathname}`, `${operation.method} ${path}`, operation.id);
    if (operation.result === 'none') assert.equal(result, undefined, operation.id);
    else if (Array.isArray(result)) assert.equal(typeof (result[0] as { id: unknown }).id, 'string', operation.id);
    else assert.equal(typeof result, 'object', operation.id);
  }
});
