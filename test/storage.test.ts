import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { ExportObjectMissingError, InvalidArgumentError, Lakeview, StorageError, UnsafeExportKeyError } from '../src/index.ts';
import { directory, openFile } from '../src/node.ts';
import { fakeClient, json, videoResource } from './support/fake.ts';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'lakeview-storage-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const SIGNED = 'https://storage.example.test/a/source.mp4?X-Amz-Signature=very-secret-signature';
const manifest = (objects: { key: string; url: string }[]) =>
  json({
    export: { scope: 'video', tiers: [], expires_in_seconds: 3600 },
    counts: { videos: 1, objects: objects.length },
    videos: [{ id: 'vid-1', title: 'clip.mp4', description: null }],
    objects: objects.map((object) => ({ video_id: 'vid-1', kind: 'source', type: null, language: null, ...object })),
  });

const session = (id: string, purpose: string, fileSize: number) => ({
  id,
  type: 'upload-sessions',
  attributes: { team_id: 42, created_by: null, file_name: 'voice.mp3', content_type: 'audio/mpeg', file_size: fileSize, part_size: 4, total_parts: 2, status: 'uploading', video_id: null, purpose, target_video_id: 'vid-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
});

test('a storage request carries no token and no trace id, and follows no redirect', async () => {
  const { lakeview, sent } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }]), new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.test/' } })]);
  const error = await lakeview.exports.video('vid-1', directory(join(folder, 'out'))).catch((thrown) => thrown);
  assert.ok(error instanceof StorageError);
  assert.equal(error.status, 302);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.redirect, 'manual');
  assert.equal(sent[1]!.headers.get('Authorization'), null);
  assert.equal(sent[1]!.headers.get('X-Trace-Id'), null);
  assert.equal(sent[1]!.headers.get('Idempotency-Key'), null);
});

test("a storage error never shows the presigned URL's query string", async () => {
  const unanswered = Object.assign(new TypeError(`fetch failed for ${SIGNED}`), { cause: new Error(SIGNED) });
  const { lakeview } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }]), unanswered, unanswered, unanswered, manifest([{ key: 'source.mp4', url: SIGNED }]), new Response('gone', { status: 404 })]);
  for (const status of [null, 404]) {
    const error = await lakeview.exports.video('vid-1', directory(join(folder, 'out'))).catch((thrown) => thrown);
    assert.equal(error.status, status);
    assert.ok(error.message.includes('https://storage.example.test/a/source.mp4'));
    assert.ok(!`${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`.includes('very-secret-signature'));
  }
});

test('a download cut short of its Content-Length is tried again and leaves no partial file', async () => {
  const short = () => new Response('sour', { headers: { 'Content-Length': '12' } });
  const { lakeview, sent } = fakeClient([manifest([{ key: 'a/source.mp4', url: SIGNED }]), short, () => new Response('source-bytes', { headers: { 'Content-Length': '12' } })]);
  const outcome = await lakeview.exports.video('vid-1', directory(join(folder, 'out')));
  assert.deepEqual(outcome.downloadedKeys, ['a/source.mp4']);
  assert.equal(sent.length, 3);
  assert.deepEqual(await readdir(join(folder, 'out/a')), ['source.mp4']);
  assert.equal(await readFile(join(folder, 'out/a/source.mp4'), 'utf8'), 'source-bytes');
});

test('a download that fails on every try leaves nothing behind and keeps the file that was there', async () => {
  await mkdir(join(folder, 'out'));
  await writeFile(join(folder, 'out/source.mp4'), 'old');
  const short = () => new Response('sour', { headers: { 'Content-Length': '12' } });
  const { lakeview } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }]), short, short, short]);
  const error = await lakeview.exports.video('vid-1', directory(join(folder, 'out'))).catch((thrown) => thrown);
  assert.ok(error instanceof StorageError);
  assert.equal(error.status, null);
  assert.deepEqual(await readdir(join(folder, 'out')), ['source.mp4']);
  assert.equal(await readFile(join(folder, 'out/source.mp4'), 'utf8'), 'old');
});

test('a key that leaves the destination through a symbolic link is refused before it is fetched', async () => {
  await mkdir(join(folder, 'out'));
  await mkdir(join(folder, 'elsewhere'));
  await symlink(join(folder, 'elsewhere'), join(folder, 'out/link'));
  const { lakeview, sent } = fakeClient([manifest([{ key: 'link/sub/file.txt', url: SIGNED }])]);
  await assert.rejects(lakeview.exports.video('vid-1', directory(join(folder, 'out'))), UnsafeExportKeyError);
  assert.equal(sent.length, 1);
  assert.deepEqual(await readdir(join(folder, 'elsewhere')), []);
});

test('one unsafe key anywhere in the manifest stops the export before its first download', async () => {
  const { lakeview, sent } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }, { key: '../escape.txt', url: SIGNED }])]);
  await assert.rejects(lakeview.exports.video('vid-1', directory(join(folder, 'out'))), UnsafeExportKeyError);
  assert.equal(sent.length, 1);
  assert.deepEqual(await readdir(join(folder, 'out')), []);
});

test('a backslash in a key is part of the file name on Unix', { skip: process.platform === 'win32' }, async () => {
  const { lakeview } = fakeClient([manifest([{ key: 'captions/en\\forced.vtt', url: SIGNED }]), new Response('WEBVTT')]);
  await lakeview.exports.video('vid-1', directory(join(folder, 'out')));
  assert.deepEqual(await readdir(join(folder, 'out/captions')), ['en\\forced.vtt']);
});

test('a download replaces a symbolic link at its path, and does not write through it', async () => {
  await mkdir(join(folder, 'out'));
  await writeFile(join(folder, 'outside.txt'), 'untouched');
  await symlink(join(folder, 'outside.txt'), join(folder, 'out/source.mp4'));
  const { lakeview } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }]), new Response('source-bytes')]);
  await lakeview.exports.video('vid-1', directory(join(folder, 'out')));
  assert.equal(await readFile(join(folder, 'outside.txt'), 'utf8'), 'untouched');
  assert.equal(await readFile(join(folder, 'out/source.mp4'), 'utf8'), 'source-bytes');
});

test('an object the manifest no longer lists after its URL expired is a named error', async () => {
  const { lakeview } = fakeClient([manifest([{ key: 'source.mp4', url: SIGNED }]), new Response(null, { status: 403 }), manifest([{ key: 'other.mp4', url: SIGNED }])]);
  const error = await lakeview.exports.video('vid-1', directory(join(folder, 'out'))).catch((thrown) => thrown);
  assert.ok(error instanceof ExportObjectMissingError);
  assert.equal(error.key, 'source.mp4');
});

test('an audio track goes up in parts and is finished with its duration', async () => {
  await writeFile(join(folder, 'voice.mp3'), '0123456');
  const urls = [1, 2].map((part) => ({ part_number: part, url: `https://storage.example.test/parts/${part}?X-Amz-Signature=s${part}` }));
  const track = { id: 'at-1', type: 'audio-tracks', attributes: {} };
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-9', 'audio_track', 7), meta: { part_size: 4, total_parts: 2, presigned_urls: urls, completed_parts: [] } }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    new Response(null, { headers: { ETag: '"e2"' } }),
    json({ data: track }, 201),
  ]);
  // The fixture track has no attributes, so the read of the last answer stops; the requests before it are what this test is about.
  await lakeview.audioTracks.upload('vid-1', await openFile(join(folder, 'voice.mp3')), 61).catch(() => {});
  assert.deepEqual(JSON.parse(sent[0]!.body as string), { file_name: 'voice.mp3', file_size: 7, content_type: 'audio/mpeg' });
  assert.deepEqual([new TextDecoder().decode(sent[1]!.body as Uint8Array), new TextDecoder().decode(sent[2]!.body as Uint8Array)], ['0123', '456']);
  assert.equal(sent[3]!.url.pathname, '/api/v1/videos/vid-1/audio-track-uploads/u-9/finalize');
  assert.deepEqual(JSON.parse(sent[3]!.body as string), { declared_duration_seconds: 61, parts: [{ part_number: 1, etag: '"e1"' }, { part_number: 2, etag: '"e2"' }] });
  assert.equal(sent[0]!.headers.get('X-Trace-Id'), sent[3]!.headers.get('X-Trace-Id'));
});

test('a file that is not audio is refused as an audio track, and a web File uploads without the Node entry point', async () => {
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-1', 'video', 3), meta: { part_size: 4, total_parts: 1, presigned_urls: [{ part_number: 1, url: SIGNED }], completed_parts: [] } }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    json({ data: videoResource('vid-1') }, 201),
  ]);
  await assert.rejects(lakeview.audioTracks.upload('vid-1', new File(['abc'], 'clip.mp4'), 3), InvalidArgumentError);
  const result = await lakeview.uploads.start(new File(['abc'], 'clip.mp4'));
  assert.equal(result.video?.id, 'vid-1');
  assert.equal(await (sent[1]!.body as Blob).text(), 'abc');
});

test('an upload files its Video in the Folder whose id came from an answer', async () => {
  const { lakeview, sent } = fakeClient([
    json({ data: session('u-1', 'video', 3), meta: { part_size: 4, total_parts: 1, presigned_urls: [{ part_number: 1, url: SIGNED }], completed_parts: [] } }, 201),
    new Response(null, { headers: { ETag: '"e1"' } }),
    json({ data: videoResource('vid-1', { folder_id: 12 }) }, 201),
  ]);
  await lakeview.uploads.start(new File(['abc'], 'clip.mp4'), { folderId: '12' });
  assert.equal(JSON.parse(sent[2]!.body as string).folder_id, 12);
});

test('an upload names its session before the first part, and a file that cannot be read is not blamed on storage', async () => {
  const { lakeview, sent, slept } = fakeClient([
    json({ data: session('u-7', 'video', 3), meta: { part_size: 4, total_parts: 1, presigned_urls: [{ part_number: 1, url: SIGNED }], completed_parts: [] } }, 201),
  ]);
  const seen: string[] = [];
  const unreadable = { name: 'clip.mp4', size: 3, slice: () => Promise.reject(new InvalidArgumentError('the file got shorter')) };
  await assert.rejects(lakeview.uploads.start(unreadable, { onSession: (started) => seen.push(started.id) }), /the file got shorter/);
  assert.deepEqual(seen, ['u-7']);
  assert.equal(sent.length, 1);
  assert.deepEqual(slept, []);
});

test('a download fails after 60 seconds without a byte, however long it has run, and is tried again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const sent: string[] = [];
    let arrive: (text: string) => void = () => {};
    const lakeview = new Lakeview({
      token: 't',
      baseUrl: 'https://api.example.test/api/v1',
      sleep: async () => {},
      fetch: async (input, init) => {
        sent.push(String(input).split('?')[0]!);
        if (sent.length === 1) return manifest([{ key: 'source.mp4', url: SIGNED }]);
        if (sent.length === 3) return new Response('source-bytes');
        // The first download sends bytes when told to, and ends only when the SDK gives up on it.
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              arrive = (text) => controller.enqueue(new TextEncoder().encode(text));
              init!.signal!.addEventListener('abort', () => controller.error(init!.signal!.reason));
            },
          }),
        );
      },
    });
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    const download = lakeview.exports.video('vid-1', directory(join(folder, 'out')));
    // The destination is checked on disk before the object is asked for, which takes a few turns.
    while (sent.length < 2) await turn();
    await turn();

    // Ten minutes in all, with a byte every 50 seconds: slow, but never silent for 60.
    for (let piece = 0; piece < 12; piece++) {
      mock.timers.tick(50_000);
      arrive('x');
      await turn();
    }
    assert.equal(sent.length, 2);

    mock.timers.tick(59_000);
    await turn();
    assert.equal(sent.length, 2);
    mock.timers.tick(1_000);

    assert.deepEqual((await download).downloadedKeys, ['source.mp4']);
    assert.equal(sent.length, 3);
    assert.equal(await readFile(join(folder, 'out/source.mp4'), 'utf8'), 'source-bytes');
  } finally {
    mock.timers.reset();
  }
});
