import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { ApiError, InvalidArgumentError, Lakeview, TransportError } from '../src/index.ts';
import { apiError, fakeClient, json, operationResource, videoResource } from './support/fake.ts';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

test('the default API address is production, and any other can be set', async () => {
  const sent: string[] = [];
  const fetch = async (input: RequestInfo | URL) => {
    sent.push(String(input));
    return json({ data: videoResource('vid-1') });
  };
  await new Lakeview({ fetch }).videos.get('vid-1');
  await new Lakeview({ fetch, baseUrl: 'http://localhost:8000/api/v1/' }).videos.get('vid-1');
  assert.deepEqual(sent, ['https://withlakeview.com/api/v1/videos/vid-1', 'http://localhost:8000/api/v1/videos/vid-1']);
});

test('two calls never share an idempotency key, and a caller can set one', async () => {
  const { lakeview, sent } = fakeClient([new Response(null, { status: 204 }), new Response(null, { status: 204 }), new Response(null, { status: 204 })]);
  await lakeview.videos.delete('vid-1');
  await lakeview.videos.delete('vid-1');
  await lakeview.videos.delete('vid-1', { idempotencyKey: 'my-key' });
  const keys = sent.map((request) => request.headers.get('Idempotency-Key'));
  assert.match(keys[0]!, /^[0-9a-f-]{36}$/);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[2], 'my-key');
});

test('every try of a request carries one fresh ULID as its trace id, and another call gets another', async () => {
  const { lakeview, sent } = fakeClient([apiError(503, 'server_error'), json({ data: videoResource('vid-1') }), json({ data: videoResource('vid-2') })]);
  await lakeview.videos.get('vid-1');
  await lakeview.videos.get('vid-2');
  const ids = sent.map((request) => request.headers.get('X-Trace-Id'));
  assert.match(ids[0]!, ULID);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], ids[2]);
});

test("the caller's trace id is sent, and a blank one is replaced", async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') }), json({ data: videoResource('vid-1') })]);
  await lakeview.videos.get('vid-1', undefined, { traceId: '01JABCDEFGHJKMNPQRSTVWXYZ0' });
  await lakeview.videos.get('vid-1', undefined, { traceId: '  ' });
  assert.equal(sent[0]!.headers.get('X-Trace-Id'), '01JABCDEFGHJKMNPQRSTVWXYZ0');
  assert.match(sent[1]!.headers.get('X-Trace-Id')!, ULID);
});

test('every request of one call shares its trace id: the pages of a list and the polls of a wait', async () => {
  const page = (id: string, current: number) => json({ data: [videoResource(id)], meta: { last_page: 2, total: 2, current_page: current } });
  const { lakeview, sent } = fakeClient([
    page('vid-a', 1),
    page('vid-b', 2),
    json({ data: operationResource('op-1', 'running') }),
    json({ data: operationResource('op-1', 'succeeded') }),
  ]);
  await lakeview.videos.list().toArray();
  await lakeview.operations.wait('op-1');
  const ids = sent.map((request) => request.headers.get('X-Trace-Id'));
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[2], ids[3]);
  assert.notEqual(ids[0], ids[2]);
});

test("an API error carries the trace id of the response, and its message names it", async () => {
  const { lakeview } = fakeClient([apiError(404, 'resource_not_found', { 'X-Trace-Id': '01JSERVERSERVERSERVERSERVE' })]);
  const error = await lakeview.videos.get('vid-1', undefined, { traceId: 'not-a-ulid' }).catch((thrown) => thrown);
  assert.ok(error instanceof ApiError);
  assert.equal(error.traceId, '01JSERVERSERVERSERVERSERVE');
  assert.match(error.message, /trace id 01JSERVERSERVERSERVERSERVE/);
});

test('an error without an answer, or without the header, carries the trace id that was sent', async () => {
  const { lakeview, sent } = fakeClient([new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed'), apiError(404, 'resource_not_found')]);
  const unanswered = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
  assert.ok(unanswered instanceof TransportError);
  assert.equal(unanswered.traceId, sent[0]!.headers.get('X-Trace-Id'));
  assert.ok(unanswered.message.includes(unanswered.traceId));

  const answered = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
  assert.equal(answered.traceId, sent[3]!.headers.get('X-Trace-Id'));
});

test('the token is not in the client, its errors or anything printed from them', async () => {
  const failure = Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED') });
  const { lakeview } = fakeClient([apiError(401, 'unauthenticated'), failure, failure, failure]);
  const refused = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
  const unanswered = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
  for (const value of [lakeview, lakeview.videos, refused, unanswered]) {
    const printed = `${inspect(value, { depth: 10, showHidden: true })} ${JSON.stringify(value)} ${String(value)} ${(value as Error).stack ?? ''}`;
    assert.ok(!printed.includes('secret-token-value'), printed);
  }
});

test('without a token no Authorization header is sent', async () => {
  const { lakeview, sent } = fakeClient([json({ data: { id: 'ta-1', type: 'test-accounts', attributes: {} } }, 201)], { token: '' });
  await lakeview.testAccounts.create().catch(() => {});
  assert.equal(sent[0]!.headers.get('Authorization'), null);
  assert.equal(sent[0]!.url.pathname, '/api/v1/test-accounts');
});

test('a wait the server asked for gets a random extra of under one second', async () => {
  const { lakeview, slept } = fakeClient([apiError(429, 'rate_limited', { 'Retry-After': '2' }), json({ data: videoResource('vid-1') })]);
  await lakeview.videos.get('vid-1');
  assert.equal(slept[0], 250);
  assert.ok(slept[1]! >= 2000 && slept[1]! < 3000, `slept ${slept[1]}`);
  assert.equal(slept.length, 2);
});

test('an API request that takes longer than the time limit counts as unanswered', async () => {
  let tries = 0;
  const lakeview = new Lakeview({
    timeoutMs: 10,
    sleep: async () => {},
    fetch: (_input, init) =>
      new Promise((_resolve, reject) => {
        tries++;
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
      }),
  });
  await assert.rejects(lakeview.videos.get('vid-1'), TransportError);
  assert.equal(tries, 3);
});

test("the caller's signal stops a call without another try", async () => {
  const controller = new AbortController();
  const { lakeview, sent } = fakeClient([
    () => {
      controller.abort(new Error('stop'));
      throw new TypeError('fetch failed');
    },
  ]);
  await assert.rejects(lakeview.videos.get('vid-1', undefined, { signal: controller.signal }), /stop/);
  assert.equal(sent.length, 1);
});

test('an API request does not follow a redirect', async () => {
  const { lakeview, sent } = fakeClient([new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.test/' } })]);
  const error = await lakeview.videos.delete('vid-1').catch((thrown) => thrown);
  assert.equal(sent[0]!.redirect, 'manual');
  assert.equal(error.status, 302);
  assert.equal(sent.length, 1);
});

test('a quota error carries the cost estimate from the top-level meta', async () => {
  const cost = { meters: [{ meter: 'storage', estimated_quantity: 5, unit: 'gb' }], would_incur_overage: true, would_cross_budget: true, verdict: 'denied', reason: 'over_budget', estimated_cost: 120 };
  const { lakeview } = fakeClient([
    json({ errors: [{ code: 'overage_budget_exceeded' }], meta: { cost } }, 402),
    json({ errors: [{ code: 'overage_budget_exceeded' }], meta: { cost: { verdict: 7 } } }, 402),
  ]);
  const error = await lakeview.videos.reprocess('vid-1').catch((thrown) => thrown);
  assert.deepEqual(error.cost, { meters: [{ meter: 'storage', estimatedQuantity: 5, unit: 'gb' }], wouldIncurOverage: true, wouldCrossBudget: true, verdict: 'denied', reason: 'over_budget', estimatedCost: 120 });
  const unreadable = await lakeview.videos.reprocess('vid-1').catch((thrown) => thrown);
  assert.equal(unreadable.kind, 'overage_budget_exceeded');
  assert.equal(unreadable.cost, null);
});

test('an id that is empty or only dots is refused before anything is sent', async () => {
  const { lakeview, sent } = fakeClient([]);
  for (const id of ['', '.', '..']) {
    await assert.rejects(lakeview.videos.delete(id), InvalidArgumentError);
  }
  assert.equal(sent.length, 0);
});

test('filters are written the way the API reads them', async () => {
  const { lakeview, sent } = fakeClient([json({ data: [], meta: { last_page: 1, total: 0 } }), json({ data: [], meta: { last_page: 1, total: 0 } }), json({ data: [], count: 0, index_status: 'ready', request_id: 'r-1' })]);
  await lakeview.videos
    .list({ folderId: null, tags: ['a', 'b'], customFields: { partner: 'Acme', regions: ['eu', 'us'], featured: true, unset: undefined as unknown as string }, notMatchingFields: true, includeSubfolders: false, customFieldsMissing: [] })
    .toArray();
  assert.deepEqual([...sent[0]!.url.searchParams], [
    ['filter[folder_id]', 'null'],
    ['filter[tags]', 'a,b'],
    ['filter[not_matching_fields]', 'true'],
    ['filter[custom_fields.partner]', 'Acme'],
    ['filter[custom_fields.regions][]', 'eu'],
    ['filter[custom_fields.regions][]', 'us'],
    ['filter[custom_fields.featured]', 'true'],
    ['page', '1'],
  ]);
  await lakeview.folders.inside(12).toArray();
  assert.deepEqual([...sent[1]!.url.searchParams], [['filter[parent_id]', '12'], ['page', '1']]);
  await lakeview.search.query({ q: 'pricing', videoIds: ['vid-1', 'vid-2'], relaxDedup: true });
  assert.deepEqual([...sent[2]!.url.searchParams], [['q', 'pricing'], ['video_ids[]', 'vid-1'], ['video_ids[]', 'vid-2'], ['relax_dedup', '1']]);
});

test('a body is written in the wire spelling and a query parameter stays out of it', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') })]);
  await lakeview.videos.update('vid-1', { title: 'New', tags: [], customFields: { partner_name: 'Acme' }, include: ['renditions'] });
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { title: 'New', tags: [], custom_fields: { partner_name: 'Acme' } });
  assert.equal(sent[0]!.url.search, '?include=renditions');
  assert.equal(sent[0]!.headers.get('Content-Type'), 'application/json');
});

test('a dry run sends Prefer: dry-run and returns the cost', async () => {
  const cost = { meters: [], would_incur_overage: false, would_cross_budget: false, verdict: 'allowed', reason: null, estimated_cost: null };
  const { lakeview, sent } = fakeClient([json({ meta: { cost } }), json({ meta: {} })]);
  assert.equal((await lakeview.videos.previewRetranscribe('vid-1', { language: 'it' })).verdict, 'allowed');
  assert.equal(sent[0]!.headers.get('Prefer'), 'dry-run');
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { language: 'it' });
  await assert.rejects(lakeview.videos.previewTranscribeAnyway('vid-1'), { kind: 'missing_field', field: 'cost' });
});

test('a caption file goes up as a multipart form', async () => {
  const asset = { id: 'as-1', type: 'assets', attributes: {} };
  const { lakeview, sent } = fakeClient([json({ data: asset }, 201)]);
  await lakeview.assets.attach('vid-1', 'en', { contents: 'WEBVTT', fileName: 'en.vtt' }).catch(() => {});
  const form = sent[0]!.body as FormData;
  assert.equal(form.get('language'), 'en');
  const file = form.get('file') as File;
  assert.equal(file.name, 'en.vtt');
  assert.equal(await file.text(), 'WEBVTT');
  assert.equal(sent[0]!.headers.get('Content-Type'), null);
});

test('a finished Operation is not asked for again, and one page of Videos reads its counts', async () => {
  const { lakeview, sent } = fakeClient([
    json({ data: operationResource('op-1', 'succeeded') }, 202),
    json({ data: [videoResource('vid-a'), videoResource('vid-b')], meta: { last_page: 3, total: 5, ready_total: 4 } }),
  ]);
  const operation = await lakeview.videos.reprocess('vid-1');
  assert.equal((await lakeview.operations.track(operation).wait()).id, 'op-1');
  assert.equal(sent.length, 1);

  const page = await lakeview.videos.page(2, { search: 'demo' });
  assert.deepEqual([page.videos.map((video) => video.id), page.page, page.lastPage, page.total, page.readyTotal], [['vid-a', 'vid-b'], 2, 3, 5, 4]);
  assert.deepEqual([...sent[1]!.url.searchParams], [['filter[search]', 'demo'], ['page', '2']]);
});

test('a wait that is not a number still pauses between polls', async () => {
  const { lakeview, slept } = fakeClient([
    json({ data: operationResource('op-1', 'running', { poll_after_seconds: '2s' }) }),
    json({ data: operationResource('op-1', 'succeeded') }),
  ]);
  await lakeview.operations.wait('op-1');
  assert.equal(slept.length, 1);
  assert.ok(slept[0]! >= 2000 && slept[0]! < 3000, `slept ${slept[0]}`);
});
