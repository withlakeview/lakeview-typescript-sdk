import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeClient, json, videoResource } from './support/fake.ts';

test('a resource is read into camelCase, with the keys of a map left as they are', async () => {
  const { lakeview } = fakeClient([json({ data: videoResource('vid-1', { custom_fields: { partner_name: 'Acme' }, added_later: 1 }) })]);
  const video = await lakeview.videos.get('vid-1');
  assert.equal(video.id, 'vid-1');
  assert.equal(video.createdAt, '2026-01-01T00:00:00Z');
  assert.deepEqual(video.createdBy, { type: 'api_key', id: '7' });
  assert.deepEqual(video.customFields, { partner_name: 'Acme' });
  assert.equal((video as unknown as { addedLater: number }).addedLater, 1);
  assert.equal(video.renditions, undefined);
});

test('a relationship is filled from included, in the order the resource names it', async () => {
  const rendition = (id: string, label: string) => ({ id, type: 'renditions', attributes: { kind: 'hls', resolution_label: label, bitrate: 1000, status: 'ready' } });
  const data = {
    ...videoResource('vid-1'),
    relationships: {
      renditions: { data: [{ id: 'r-2', type: 'renditions' }, { id: 'r-1', type: 'renditions' }] },
      folder: { data: null },
    },
  };
  const { lakeview, sent } = fakeClient([json({ data, included: [rendition('r-1', '720p'), rendition('r-2', '1080p')] })]);
  const video = await lakeview.videos.get('vid-1', { include: ['renditions', 'folder'] });
  assert.equal(sent[0]!.url.search, '?include=renditions%2Cfolder');
  assert.deepEqual(video.renditions?.map((item) => [item.id, item.resolutionLabel]), [['r-2', '1080p'], ['r-1', '720p']]);
  assert.equal(video.folder, null);
});

test('a nullable field the API left out reads as null, and an always-sent one throws', async () => {
  const withoutDescription = videoResource('vid-1');
  delete (withoutDescription.attributes as Record<string, unknown>).description;
  const withoutTitle = videoResource('vid-1', { title: null });
  const { lakeview } = fakeClient([json({ data: withoutDescription }), json({ data: withoutTitle }), json({})]);
  assert.equal((await lakeview.videos.get('vid-1')).description, null);
  await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'missing_field', field: 'title', status: 200 });
  await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'missing_field', field: 'data' });
});

test('the meta of an answer is read beside the resource', async () => {
  const data = { id: 'op-1', type: 'operations', attributes: { type: 'media.transcode', status: 'running', status_reason: null, progress: { percentage: 0, stages: {} }, result: null, error: null, poll_after_seconds: null } };
  const { lakeview } = fakeClient([json({ data, meta: { poll_after_seconds: 4, partial: false } }, 202)]);
  const operation = await lakeview.videos.reprocess('vid-1');
  assert.deepEqual(operation.meta, { pollAfterSeconds: 4, partial: false });
  assert.deepEqual(operation.progress.stages, {});
});

test('folders.get with include returns its Folders and Videos as typed records', async () => {
  const folder = (id: string, name: string, relationships?: object) => ({
    id,
    type: 'folders',
    attributes: { team_id: '42', created_by: null, name, parent_id: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ...(relationships ? { relationships } : {}),
  });
  const data = folder('9', 'Webinars', {
    subfolders: { data: [{ id: '11', type: 'folders' }, { id: '10', type: 'folders' }] },
    videos: { data: [{ id: 'vid-b', type: 'videos' }, { id: 'vid-a', type: 'videos' }] },
  });
  const included = [folder('10', 'Q1'), folder('11', 'Q2'), videoResource('vid-a'), videoResource('vid-b', { title: 'Second' })];
  const { lakeview, sent } = fakeClient([json({ data, included, meta: { subfolders_count: 2, videos_count: 2 } })]);

  const read = await lakeview.folders.get('9', { include: ['subfolders', 'videos'] });
  assert.equal(sent[0]!.url.search, '?include=subfolders%2Cvideos');
  assert.deepEqual(read.subfolders?.map((each) => [each.id, each.name]), [['11', 'Q2'], ['10', 'Q1']]);
  assert.deepEqual(read.videos?.map((each) => [each.id, each.title]), [['vid-b', 'Second'], ['vid-a', 'Title of vid-a']]);
  assert.deepEqual(read.meta, { subfoldersCount: 2, videosCount: 2 });
});

test("the resource's own meta is read beside its attributes: a Video's actions, a listed Folder's count", async () => {
  const folder = (id: string, meta?: object) => ({
    id,
    type: 'folders',
    attributes: { team_id: '42', created_by: null, name: 'Webinars', parent_id: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ...(meta ? { meta } : {}),
  });
  const withoutActions: Record<string, unknown> = videoResource('vid-1');
  delete withoutActions.meta;
  const { lakeview } = fakeClient([
    json({ data: videoResource('vid-1') }),
    json({ data: withoutActions }),
    json({ data: [folder('9', { videos_count: 12 })], meta: { last_page: 1, total: 1 } }),
    json({ data: folder('9') }, 201),
  ]);

  assert.deepEqual((await lakeview.videos.get('vid-1')).availableActions, ['show_video', 'archive_video']);
  await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'missing_field', field: 'available_actions', status: 200 });
  const listed = await lakeview.folders.list().toArray();
  assert.equal(listed[0]!.videosCount, 12);
  // A Folder from a write carries no count.
  assert.equal('videosCount' in (await lakeview.folders.create({ name: 'Webinars' })), false);
});
