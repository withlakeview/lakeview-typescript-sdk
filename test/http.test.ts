import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  const error = await lakeview.videos.get('vid-1').catch((thrown) => thrown);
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
  // A real request keeps the process alive through its socket. This fake one has none, and
  // Node 22 would exit with the limit's timer still pending, so the test holds a timer of its own.
  const alive = setTimeout(() => {}, 10_000);
  try {
    await assert.rejects(lakeview.videos.get('vid-1'), TransportError);
  } finally {
    clearTimeout(alive);
  }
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

test('a body is written in the wire spelling', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') })]);
  await lakeview.videos.update('vid-1', { title: 'New', tags: [], customFields: { partner_name: 'Acme' } });
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { title: 'New', tags: [], custom_fields: { partner_name: 'Acme' } });
  assert.equal(sent[0]!.url.search, '');
  assert.equal(sent[0]!.headers.get('Content-Type'), 'application/json');
});

test('an id read from an answer can be passed to the next call, whether it came as a string or a number', async () => {
  const folder = { id: '12', type: 'folders', attributes: { team_id: 42, created_by: null, name: 'Webinars', parent_id: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' } };
  const { lakeview, sent } = fakeClient([
    json({ data: folder }, 201),
    json({ data: videoResource('vid-1', { folder_id: 12 }) }),
    json({ data: { ...folder, id: '13' } }),
    json({ data: folder, meta: { subfolders_count: 0, videos_count: 1 } }),
    json({ data: [], count: 0, index_status: 'ready', request_id: 'r-1' }),
  ]);
  const created = await lakeview.folders.create({ name: 'Webinars' });
  assert.equal(created.id, '12');
  const video = await lakeview.videos.moveToFolder('vid-1', { folderId: created.id });
  assert.deepEqual(JSON.parse(sent[1]!.body as string), { folder_id: 12 });
  await lakeview.folders.move('13', { parentId: created.id });
  assert.deepEqual(JSON.parse(sent[2]!.body as string), { parent_id: 12 });

  assert.equal(video.folderId, 12);
  await lakeview.folders.get(video.folderId!);
  assert.equal(sent[3]!.url.pathname, '/api/v1/folders/12');
  await lakeview.search.query({ q: 'pricing', folderId: created.id });
  assert.deepEqual([...sent[4]!.url.searchParams], [['q', 'pricing'], ['folder_id', '12']]);
});

test('a dry run sends Prefer: dry-run and returns the cost', async () => {
  const cost = { meters: [], would_incur_overage: false, would_cross_budget: false, verdict: 'allowed', reason: null, estimated_cost: null };
  const { lakeview, sent } = fakeClient([json({ meta: { cost } }), json({ meta: {} })]);
  assert.equal((await lakeview.videos.previewRetranscribe('vid-1', { language: 'it' })).verdict, 'allowed');
  assert.equal(sent[0]!.headers.get('Prefer'), 'dry-run');
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { language: 'it' });
  await assert.rejects(lakeview.videos.previewTranscribeAnyway('vid-1'), { kind: 'missing_field', field: 'cost' });
});

test('every write the server can price has a dry run', async () => {
  const cost = { meters: [], would_incur_overage: false, would_cross_budget: false, verdict: 'allowed', reason: null, estimated_cost: 3 };
  const { lakeview, sent } = fakeClient(Array.from({ length: 5 }, () => json({ meta: { cost } })));
  const costs = [
    await lakeview.videos.previewRetranscribe('vid-1'),
    await lakeview.videos.previewTranscribeAnyway('vid-1'),
    await lakeview.videos.previewRequestCaptionTranslations('vid-1', { targetLanguages: ['it', 'de'] }),
    await lakeview.videos.previewReprocess('vid-1'),
    await lakeview.videos.previewRetryFailed('vid-1'),
  ];
  assert.deepEqual(costs.map((each) => each.estimatedCost), [3, 3, 3, 3, 3]);
  assert.deepEqual(
    sent.map((request) => `${request.method} ${request.url.pathname} ${request.headers.get('Prefer')}`),
    ['retranscribe', 'transcribe-anyway', 'caption-translations', 'reprocess', 'retry-failed'].map((action) => `POST /api/v1/videos/vid-1/${action} dry-run`),
  );
  assert.deepEqual(JSON.parse(sent[2]!.body as string), { target_languages: ['it', 'de'] });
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

test('a token that cannot be a header is refused when the client is made, and the error does not show it', () => {
  for (const token of ['tok_SECRET\nVALUE', 'tok_SECRET VALUE', 'tok_SECRET\n', 'tok_SECRET\u20ac']) {
    assert.throws(
      () => new Lakeview({ token }),
      (error: unknown) => error instanceof InvalidArgumentError && !inspect(error, { depth: 10 }).includes('tok_SECRET'),
    );
  }
});

test("the caller's idempotency key is refused before anything is sent when Lakeview would not take it", async () => {
  const { lakeview, sent } = fakeClient([]);
  for (const idempotencyKey of ['', '  ', 'line\nbreak', 'k\u20ac', 'k'.repeat(256)]) {
    await assert.rejects(lakeview.videos.delete('vid-1', { idempotencyKey }), InvalidArgumentError);
  }
  assert.equal(sent.length, 0);
});

test('a trace id that is not a ULID is refused before anything is sent', async () => {
  const { lakeview, sent } = fakeClient([]);
  // The last is 26 Crockford characters, but a ULID starts no higher than 7.
  for (const traceId of ['checkout-7f3a', '01JQ8Z5K3V9X2M4N6P8R0T1W3', 'bad\nid', '81JQ8Z5K3V9X2M4N6P8R0T1W3Y']) {
    await assert.rejects(lakeview.videos.get('vid-1', undefined, { traceId }), InvalidArgumentError);
    await assert.rejects(lakeview.videos.list(undefined, { traceId }).toArray(), InvalidArgumentError);
    await assert.rejects(lakeview.operations.wait('op-1', { traceId }), InvalidArgumentError);
    await assert.rejects(lakeview.uploads.start(new File(['abc'], 'clip.mp4'), { traceId }), InvalidArgumentError);
  }
  assert.equal(sent.length, 0);
});

test('a lower-case ULID is sent as the trace id', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') })]);
  await lakeview.videos.get('vid-1', undefined, { traceId: '01jq8z5k3v9x2m4n6p8r0t1w3y' });
  assert.equal(sent[0]!.headers.get('X-Trace-Id'), '01jq8z5k3v9x2m4n6p8r0t1w3y');
});

test('an abort ends the wait before the next try at once', async () => {
  const controller = new AbortController();
  let waiting = (): void => {};
  const started = new Promise<void>((resolve) => (waiting = resolve));
  const sleep = (): Promise<void> => {
    waiting();
    return new Promise(() => {});
  };
  const { lakeview, sent } = fakeClient([apiError(429, 'rate_limited', { 'Retry-After': '300' })], { sleep });
  const call = lakeview.videos.get('vid-1', undefined, { signal: controller.signal });
  await started;
  controller.abort(new Error('stop'));
  await assert.rejects(call, /stop/);
  assert.equal(sent.length, 1);
});

test('an abort ends the wait before the next poll at once', async () => {
  const controller = new AbortController();
  let waiting = (): void => {};
  const started = new Promise<void>((resolve) => (waiting = resolve));
  const sleep = (): Promise<void> => {
    waiting();
    return new Promise(() => {});
  };
  const { lakeview, sent } = fakeClient([json({ data: operationResource('op-1', 'running', { poll_after_seconds: 300 }) })], { sleep });
  const wait = lakeview.operations.wait('op-1', { signal: controller.signal });
  await started;
  controller.abort(new Error('stop'));
  await assert.rejects(wait, /stop/);
  assert.equal(sent.length, 1);
});

test("an abort ends the SDK's own timer, so nothing keeps the process waiting", async () => {
  let tries = 0;
  const lakeview = new Lakeview({
    fetch: async () => {
      tries++;
      return apiError(429, 'rate_limited', { 'Retry-After': '2' });
    },
  });
  const began = Date.now();
  await assert.rejects(lakeview.videos.get('vid-1', undefined, { signal: AbortSignal.timeout(20) }), { name: 'TimeoutError' });
  assert.ok(Date.now() - began < 200, `returned after ${Date.now() - began} ms`);
  assert.equal(tries, 1);
});

test('an API error lists every entry the server sent, with the field each is about', async () => {
  const { lakeview } = fakeClient([
    json(
      {
        errors: [
          { status: '422', code: 'validation_failed', title: 'Invalid.', detail: 'The title is too long.', source: { pointer: '/title' } },
          { status: '422', code: 'validation_failed', title: 'Invalid.', detail: 'The page must be a number.', source: { parameter: 'page' } },
          'not an entry',
        ],
      },
      422,
    ),
    new Response('<html>Bad gateway</html>', { status: 400 }),
  ]);
  const error = await lakeview.videos.update('vid-1', { title: 'x', tags: [] }).catch((thrown) => thrown);
  assert.ok(error instanceof ApiError);
  assert.equal(error.detail, 'The title is too long.');
  assert.deepEqual(error.errors, [
    { code: 'validation_failed', title: 'Invalid.', detail: 'The title is too long.', pointer: '/title', parameter: null },
    { code: 'validation_failed', title: 'Invalid.', detail: 'The page must be a number.', pointer: null, parameter: 'page' },
  ]);
  const unreadable = await lakeview.videos.update('vid-1', { title: 'x', tags: [] }).catch((thrown) => thrown);
  assert.deepEqual(unreadable.errors, []);
});

test('an API request names the SDK and its version, except in a browser', async () => {
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'));
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') }), json({ data: videoResource('vid-1') })]);
  await lakeview.videos.get('vid-1');
  assert.equal(sent[0]!.headers.get('User-Agent'), `lakeview-typescript-sdk/${version}`);

  // A browser is told apart by the name it gives itself, which a worker inside it has too.
  const runtime = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' } });
  try {
    const inBrowser = fakeClient([json({ data: videoResource('vid-1') })]);
    await inBrowser.lakeview.videos.get('vid-1');
    assert.equal(inBrowser.sent[0]!.headers.get('User-Agent'), null);
  } finally {
    Object.defineProperty(globalThis, 'navigator', runtime);
  }
});
