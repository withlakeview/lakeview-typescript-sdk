import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { LakeviewError } from '../src/index.ts';
import { openFile } from '../src/node.ts';
import { apiError, fakeClient, json, videoResource } from './support/fake.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'lakeview-storage-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const SIGNED = 'https://storage.example.test/a/source.mp4?X-Amz-Signature=very-secret-signature';
const session = (id: string, purpose: string, fileSize: number, urls: { part_number: number; url: string }[]) => ({
  id,
  type: 'upload-sessions',
  attributes: { team_id: '42', created_by: null, file_name: 'voice.mp3', content_type: 'audio/mpeg', file_size: fileSize, part_size: 4, total_parts: 2, status: 'uploading', video_id: null, purpose, target_video_id: 'vid-1', presigned_urls: urls, completed_parts: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
});

const ONE_PART = [{ part_number: 1, url: SIGNED }];

test('a storage request carries no token, and follows no redirect', async () => {
  const { lakeview, sent } = fakeClient([json({ data: session('u-1', 'video', 3, ONE_PART) }, 201), new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.test/' } })]);
  const error = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4').catch((thrown: unknown) => thrown);
  assert.ok(error instanceof LakeviewError);
  assert.equal(error.kind, 'storage');
  assert.equal(error.status, 302);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.redirect, 'manual');
  assert.equal(sent[1]!.headers.get('Authorization'), null);
  assert.equal(sent[1]!.headers.get('Idempotency-Key'), null);
});

test("a storage error never shows the presigned URL's query string", async () => {
  const unanswered = Object.assign(new TypeError(`fetch failed for ${SIGNED}`), { cause: new Error(SIGNED) });
  const { lakeview } = fakeClient([json({ data: session('u-1', 'video', 3, ONE_PART) }, 201), unanswered, unanswered, unanswered, json({ data: session('u-2', 'video', 3, ONE_PART) }, 201), new Response('gone', { status: 404 })]);
  for (const status of [null, 404]) {
    const error = (await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4').catch((thrown: unknown) => thrown)) as LakeviewError;
    assert.equal(error.kind, 'storage');
    assert.equal(error.status, status);
    assert.ok(error.message.includes('https://storage.example.test/a/source.mp4'));
    assert.ok(!`${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`.includes('very-secret-signature'));
  }
});

test('a failed start gives the caller the Upload Session id to resume', async () => {
  const { lakeview } = fakeClient([
    json({ data: session('u-7', 'video', 3, ONE_PART) }, 201),
    new Response(null, { status: 403 }),
  ]);
  const error = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4').catch((thrown: unknown) => thrown);
  assert.ok(error instanceof LakeviewError);
  assert.equal(error.kind, 'storage');
  assert.equal(error.uploadSessionId, 'u-7');
});

test('start returns the Video when the finalize answer leaves out search_listing', async () => {
  const { lakeview } = fakeClient([
    json({ data: session('u-8', 'video', 3, ONE_PART) }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    json({ data: videoResource('vid-1', { search_listing: undefined }) }, 201),
  ]);
  const { video } = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4');
  assert.equal(video.id, 'vid-1');
  assert.equal(video.searchListing, false);
});

test('resume finishes an upload with no URLs when storage already has every part', async () => {
  const data = session('u-9', 'video', 3, []);
  const attributes = { ...data.attributes, total_parts: 1, presigned_urls: null, completed_parts: [{ part_number: 1, etag: 'e1' }] };
  const { lakeview } = fakeClient([json({ data: { ...data, attributes } }), json({ data: videoResource('vid-1') })]);
  const { session: resumed, video } = await lakeview.uploads.resume('u-9', new File(['abc'], 'clip.mp4'));
  assert.equal(resumed.presignedUrls, null);
  assert.equal(video.id, 'vid-1');
});

test('start has no Upload Session id when createSession fails', async () => {
  const { lakeview } = fakeClient([apiError(422, 'validation_failed')]);
  const error = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4').catch((thrown: unknown) => thrown);
  assert.ok(error instanceof LakeviewError);
  assert.equal(error.kind, 'validation_failed');
  assert.equal(error.uploadSessionId, undefined);
});

test('an audio track goes up in parts and is finished with its duration', async () => {
  await writeFile(join(folder, 'voice.mp3'), '0123456');
  const urls = [1, 2].map((part) => ({ part_number: part, url: `https://storage.example.test/parts/${part}?X-Amz-Signature=s${part}` }));
  const track = { id: 'at-1', type: 'audio-tracks', attributes: {} };
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-9', 'audio_track', 7, urls) }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    new Response(null, { headers: { ETag: '"e2"' } }),
    json({ data: track }, 201),
  ]);
  // The fixture track has no attributes, so the read of the last answer stops; the requests before it are what this test is about.
  await lakeview.audioTracks.upload('vid-1', await openFile(join(folder, 'voice.mp3')), 'audio/mpeg', 61).catch(() => {});
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { file_name: 'voice.mp3', file_size: 7, content_type: 'audio/mpeg' });
  assert.deepEqual([new TextDecoder().decode(sent[1]!.body as Uint8Array), new TextDecoder().decode(sent[2]!.body as Uint8Array)], ['0123', '456']);
  assert.equal(sent[3]!.url.pathname, '/api/v1/videos/vid-1/audio-track-uploads/u-9/finalize');
  assert.deepEqual(JSON.parse(sent[3]!.body as string), { declared_duration_seconds: 61, parts: [{ part_number: 1, etag: '"e1"' }, { part_number: 2, etag: '"e2"' }] });
});

test('a web File uploads without the Node entry point', async () => {
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-1', 'video', 3, [{ part_number: 1, url: SIGNED }]) }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    json({ data: videoResource('vid-1') }, 201),
  ]);
  const result = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), 'video/mp4');
  assert.equal(result.video.id, 'vid-1');
  assert.equal(await (sent[1]!.body as Blob).text(), 'abc');
});

test('a file that cannot be read is not blamed on storage', async () => {
  const { lakeview, sent, slept } = fakeClient([
    json({ data: session('u-7', 'video', 3, [{ part_number: 1, url: SIGNED }]) }, 201),
  ]);
  const unreadable = { name: 'clip.mp4', size: 3, slice: () => Promise.reject(new LakeviewError('invalid_argument', 'the file got shorter')) };
  await assert.rejects(lakeview.uploads.start(unreadable, 'video/mp4'), /the file got shorter/);
  assert.equal(sent.length, 1);
  assert.deepEqual(slept, []);
});

test('an upload goes on to its end whatever onProgress returns, and a session the caller made is sent with resume', async () => {
  const urls = [1, 2].map((part) => ({ part_number: part, url: `https://storage.example.test/parts/${part}?X-Amz-Signature=s${part}` }));
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-3', 'video', 7, urls) }, 201),
    json({ data: session('u-3', 'video', 7, urls) }),
    new Response(null, { headers: { ETag: '"e1"' } }),
    new Response(null, { headers: { ETag: '"e2"' } }),
    json({ data: videoResource('vid-3') }, 201),
  ]);
  const made = await lakeview.uploads.createSession({ fileName: 'clip.mp4', fileSize: 7, contentType: 'video/mp4' });
  const result = await lakeview.uploads.resume(made.id, new File(['0123456'], 'clip.mp4'), { onProgress: () => false });
  assert.equal(result.video.id, 'vid-3');
  assert.deepEqual(sent.map((request) => `${request.method} ${request.url.pathname}`), [
    'POST /api/v1/uploads',
    'POST /api/v1/uploads/u-3/resume',
    'PUT /parts/1',
    'PUT /parts/2',
    'POST /api/v1/uploads/u-3/finalize',
  ]);
});
