import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { inspect } from 'node:util';
import { Lakeview, LakeviewError, type ClientOptions } from '../src/index.ts';
import { all, apiError, fakeClient, json, videoResource } from './support/fake.ts';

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

test('a credential the caller sends is in no error of the call', async () => {
  const address = 'https://media.example.test/master.mp4?signature=let-me-in';
  const failure = Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED') });
  const { lakeview } = fakeClient([apiError(422, 'validation_failed'), failure, failure, failure]);
  for (const kind of ['validation_failed', 'transport']) {
    const error = await lakeview.imports.createFromUrl({ url: address }).catch((thrown) => thrown);
    assert.equal(error.kind, kind);
    const printed = `${inspect(error, { depth: 10, showHidden: true })} ${JSON.stringify(error)} ${String(error)} ${error.stack}`;
    assert.ok(!printed.includes('let-me-in'), printed);
  }
});

test('without a token no Authorization header is sent', async () => {
  const { lakeview, sent } = fakeClient([json({ data: { id: 'ta-1', type: 'test-accounts', attributes: {} } }, 201)], { token: '' });
  await lakeview.testAccounts.create().catch(() => {});
  assert.equal(sent[0]!.headers.get('Authorization'), null);
  assert.equal(sent[0]!.url.pathname, '/api/v1/test-accounts');
});

test('a 429 with Retry-After 45 waits 45 seconds plus under a second of jitter before retrying', async () => {
  const { lakeview, slept } = fakeClient([apiError(429, 'rate_limited', { 'Retry-After': '45' }), json({ data: videoResource('vid-1') })]);
  assert.equal((await lakeview.videos.get('vid-1')).id, 'vid-1');
  assert.equal(slept[0], 250);
  assert.ok(slept[1]! >= 45_000 && slept[1]! < 46_000, `slept ${slept[1]}`);
  assert.equal(slept.length, 2);
});

for (const seconds of [1000, 9_000_000_000]) {
  test(`a retry_after_seconds of ${seconds} is capped at 300 seconds before jitter`, async () => {
    const failure = json({ errors: [{ code: 'rate_limited', meta: { retryable: true, retry_after_seconds: seconds } }] }, 429);
    const { lakeview, slept } = fakeClient([failure, json({ data: videoResource('vid-1') })]);
    assert.equal((await lakeview.videos.get('vid-1')).id, 'vid-1');
    assert.equal(slept[0], 250);
    assert.ok(slept[1]! >= 300_000 && slept[1]! < 301_000, `slept ${slept[1]}`);
    assert.equal(slept.length, 2);
  });
}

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
    await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'transport' });
  } finally {
    clearTimeout(alive);
  }
  assert.equal(tries, 3);
});

/** Every answer takes 26 seconds. All times, the SDK's limits too, are divided by 50, so a test does not wait that long. */
function slowClient(t: TestContext, options: ClientOptions = {}) {
  const limit = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => limit.call(AbortSignal, milliseconds / 50));
  const tries: string[] = [];
  const lakeview = new Lakeview({
    sleep: async () => {},
    fetch: (input, init) =>
      new Promise((resolve, reject) => {
        tries.push(new URL(String(input)).pathname);
        const answer = setTimeout(() => resolve(json({ data: videoResource('vid-1') })), 26_000 / 50);
        init!.signal!.addEventListener('abort', () => {
          clearTimeout(answer);
          reject(init!.signal!.reason);
        });
      }),
    ...options,
  });
  return { lakeview, tries };
}

const FINALIZE = { parts: [{ partNumber: 1, etag: '"a"' }] };

test('writes and export reads get 30 seconds per try and ordinary reads get 8', async (t) => {
  const limits = t.mock.method(AbortSignal, 'timeout');
  const missing = () => json({ errors: [{ code: 'not_found' }] }, 404);
  const { lakeview } = fakeClient([missing(), missing(), missing(), missing()]);
  await assert.rejects(lakeview.videos.archive('vid-1'), { status: 404 });
  await assert.rejects(lakeview.exports.manifestForVideo('vid-1', { tiers: ['renditions', 'assets'] }), { status: 404 });
  await assert.rejects(lakeview.exports.get('export-1'), { status: 404 });
  await assert.rejects(lakeview.videos.get('vid-1'), { status: 404 });
  assert.deepEqual(limits.mock.calls.map((call) => call.arguments[0]), [30_000, 30_000, 30_000, 8_000]);
});

test('a call that finishes an upload waits 26 seconds for an answer and a Video read times out', async (t) => {
  const { lakeview, tries } = slowClient(t);
  assert.equal((await lakeview.uploads.finalize('u-1', FINALIZE)).id, 'vid-1');
  // The answer is a Video, so the next two cannot read it. That it arrived on the first try is the point.
  await lakeview.audioTracks.finalizeUpload('vid-1', 'u-2', { ...FINALIZE, declaredDurationSeconds: 9 }).catch((error) => assert.notEqual(error.kind, 'transport'));
  await lakeview.videos.replaceSource('vid-1', { ...FINALIZE, uploadSessionId: 'u-3' }).catch((error) => assert.notEqual(error.kind, 'transport'));
  await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'transport' });
  const video = '/api/v1/videos/vid-1';
  assert.deepEqual(tries, ['/api/v1/uploads/u-1/finalize', `${video}/audio-track-uploads/u-2/finalize`, `${video}/replace-source`, video, video, video]);
});

test('a timeoutMs of the caller holds for a finalize call too', async (t) => {
  const { lakeview, tries } = slowClient(t, { timeoutMs: 5_000 });
  await assert.rejects(lakeview.uploads.finalize('u-1', FINALIZE), { kind: 'transport' });
  assert.equal(tries.length, 3);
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

test('an id that is empty or only dots is refused before anything is sent', async () => {
  const { lakeview, sent } = fakeClient([]);
  for (const id of ['', '.', '..']) {
    await assert.rejects(lakeview.videos.delete(id), { kind: 'invalid_argument' });
  }
  assert.equal(sent.length, 0);
});

test('filters are written the way the API reads them', async () => {
  const { lakeview, sent } = fakeClient([json({ data: [], meta: { last_page: 1, total: 0 } }), json({ data: [], meta: { last_page: 1, total: 0 } }), json({ data: { id: 's-1', type: 'searches', attributes: {} } })]);
  await all(
    lakeview.videos.list({ folderId: null, tags: ['a', 'b'], customFieldsMissing: [], origin: ['uploaded', 'imported'], include: ['renditions', 'folder'], customFields: { partner: 'Acme', regions: ['eu', 'us'], featured: true, unset: undefined as unknown as string }, notMatchingFields: true, includeSubfolders: false }),
  );
  assert.deepEqual([...sent[0]!.url.searchParams], [
    ['filter[folder_id]', 'null'],
    ['filter[tags]', 'a,b'],
    ['filter[not_matching_fields]', 'true'],
    ['filter[origin]', 'uploaded,imported'],
    ['filter[custom_fields.partner]', 'Acme'],
    ['filter[custom_fields.regions][]', 'eu'],
    ['filter[custom_fields.regions][]', 'us'],
    ['filter[custom_fields.featured]', 'true'],
    ['include', 'renditions,folder'],
    ['page', '1'],
  ]);
  await all(lakeview.folders.list({ parentId: '12' }));
  assert.deepEqual([...sent[1]!.url.searchParams], [['filter[parent_id]', '12'], ['page', '1']]);
  // The fixture search has no attributes, so the read of the answer stops; the query is what this test is about.
  await lakeview.search.query({ q: 'pricing', videoIds: ['vid-1', 'vid-2'], relaxDedup: true }).catch(() => {});
  assert.deepEqual([...sent[2]!.url.searchParams], [['q', 'pricing'], ['video_ids[]', 'vid-1'], ['video_ids[]', 'vid-2'], ['relax_dedup', '1']]);
});

test('a body is written in the wire spelling', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') })]);
  await lakeview.videos.update('vid-1', { title: 'New', tags: [], customFields: { partner_name: 'Acme' } });
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { title: 'New', tags: [], custom_fields: { partner_name: 'Acme' } });
  assert.equal(sent[0]!.url.search, '');
  assert.equal(sent[0]!.headers.get('Content-Type'), 'application/json');
});

test('a write sends its query parameters in the address and the rest as the body', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') }), json({ data: videoResource('vid-1') })]);
  await lakeview.videos.update('vid-1', { title: 'New', tags: ['a'], include: ['folder', 'renditions'] });
  assert.deepEqual([...sent[0]!.url.searchParams], [['include', 'folder,renditions']]);
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { title: 'New', tags: ['a'] });
  // An empty list would reach the API as an empty value, which it refuses.
  await lakeview.videos.archive('vid-1', { include: [] });
  assert.equal(sent[1]!.url.search, '');
});

test('a key that is no parameter of a call without a body is refused before anything is sent', async () => {
  const { lakeview, sent } = fakeClient([]);
  // Request options passed where the parameters go would otherwise be dropped, and the write sent without the caller's key.
  const options = { idempotencyKey: 'reprocess-1' } as object;
  await assert.rejects(lakeview.videos.reprocess('vid-1', options), { kind: 'invalid_argument', message: /idempotencyKey is not a parameter of this call/ });
  assert.equal(sent.length, 0);
});

test('a comma list given as one string is sent as it is', async () => {
  const { lakeview, sent } = fakeClient([json({ data: [], meta: { last_page: 1, total: 0 } })]);
  await all(lakeview.videos.list({ tags: 'a,b' as unknown as string[] }));
  assert.deepEqual([...sent[0]!.url.searchParams], [['filter[tags]', 'a,b'], ['page', '1']]);
});

test('a token that cannot be a header is refused when the client is made, and the error does not show it', () => {
  for (const token of ['tok_SECRET\nVALUE', 'tok_SECRET VALUE', 'tok_SECRET\n', 'tok_SECRET\u20ac']) {
    assert.throws(
      () => new Lakeview({ token }),
      (error: unknown) => error instanceof LakeviewError && error.kind === 'invalid_argument' && !inspect(error, { depth: 10 }).includes('tok_SECRET'),
    );
  }
});

test("the caller's idempotency key is refused before anything is sent when Lakeview would not take it", async () => {
  const { lakeview, sent } = fakeClient([]);
  for (const idempotencyKey of ['', '  ', 'line\nbreak', 'k\u20ac', 'k'.repeat(256)]) {
    await assert.rejects(lakeview.videos.delete('vid-1', { idempotencyKey }), { kind: 'invalid_argument' });
  }
  assert.equal(sent.length, 0);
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
  assert.ok(error instanceof LakeviewError);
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

test('a dry run sends Prefer: dry-run and reads the cost estimate', async () => {
  const estimate = { id: 'ce-1', type: 'cost-estimates', attributes: { meters: [{ meter: 'transcription_minutes', estimated_quantity: 3, unit: 'minute' }], would_incur_overage: false, would_cross_budget: false, verdict: 'allowed', reason: null, estimated_cost: 0 } };
  const { lakeview, sent } = fakeClient([json({ data: estimate }), json({ data: estimate })]);
  const cost = await lakeview.videos.retranscribeDryRun('vid-1', { language: 'de' });
  assert.equal(sent[0]!.headers.get('Prefer'), 'dry-run');
  assert.equal(`${sent[0]!.method} ${sent[0]!.url.pathname}`, 'POST /api/v1/videos/vid-1/retranscribe');
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { language: 'de' });
  assert.equal(cost.meters[0]!.estimatedQuantity, 3);
  await lakeview.uploads.createSessionDryRun({ fileName: 'clip.mp4', fileSize: 10, contentType: 'video/mp4' });
  assert.equal(sent[1]!.headers.get('Prefer'), 'dry-run');
});

test('a call that is no dry run sends no Prefer header', async () => {
  const { lakeview, sent } = fakeClient([json({ data: videoResource('vid-1') })]);
  await lakeview.videos.get('vid-1');
  assert.equal(sent[0]!.headers.get('Prefer'), null);
});

test('a write that answers with many is sent once, when it is called', async () => {
  const translation = { id: 'ct-1', type: 'caption-translations', attributes: { language: 'de', status: 'queued', detail: null } };
  const { lakeview, sent } = fakeClient([json({ data: [translation] }, 202)]);
  const pending = lakeview.videos.requestCaptionTranslations('vid-1', { targetLanguages: ['de'] });
  assert.ok(pending instanceof Promise);
  assert.deepEqual(await pending, [{ id: 'ct-1', language: 'de', status: 'queued', detail: null }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.method, 'POST');
});

test('an Event File goes up whole on every try, with 300 seconds for each', async (t) => {
  const limits = t.mock.method(AbortSignal, 'timeout');
  const file = { id: 'file-1', type: 'event-files', attributes: { live_event_id: 'event-1', name: 'slides.pdf', size_bytes: 10, guest_name: null, is_shared: false, shared_at: null, opens_count: 0 } };
  const unchecked = json({ errors: [{ status: '503', code: 'event_file_check_unavailable', meta: { retryable: true } }] }, 503);
  const { lakeview, sent } = fakeClient([unchecked, json({ data: file }, 201), json({ data: file }), json({ data: [file] })]);
  const form = new FormData();
  form.append('file', new Blob(['%PDF-1.4 a']), 'slides.pdf');

  const added = await lakeview.liveEvents.addFile('event-1', form);
  await lakeview.liveEvents.replaceFile('event-1', added.id, form);
  for await (const listed of lakeview.liveEvents.files('event-1')) assert.equal(listed.id, 'file-1');

  assert.equal(added.name, 'slides.pdf');
  assert.deepEqual(sent.map((request) => request.method), ['POST', 'POST', 'PUT', 'GET']);
  for (const request of sent.slice(0, 3)) {
    const body = request.body as FormData;
    assert.equal(await (body.get('file') as File).text(), '%PDF-1.4 a');
  }
  assert.deepEqual(limits.mock.calls.map((call) => call.arguments[0]), [300_000, 300_000, 300_000, 8_000]);
});

test('a caption file goes up as the multipart form the caller built', async () => {
  const { lakeview, sent } = fakeClient([json({ data: { id: 'as-1', type: 'assets', attributes: {} } }, 201)]);
  const form = new FormData();
  form.append('language', 'de');
  form.append('file', new Blob(['WEBVTT']), 'de.vtt');
  // The fixture Asset has no attributes, so the read of the answer stops; the request is what this test is about.
  await lakeview.assets.attach('vid-1', form).catch(() => {});
  assert.equal(sent[0]!.body, form);
  assert.equal(sent[0]!.headers.get('Content-Type'), null);
});
