import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, fakeClient, json, videoResource } from './support/fake.ts';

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

test("a listed Video's search markup keeps the schema.org keys of its VideoObject, so it prints as JSON-LD", async () => {
  const videoObject = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: 'Intro',
    thumbnailUrl: 'https://cdn.example.test/poster.jpg',
    uploadDate: '2026-01-01T00:00:00Z',
    embedUrl: 'https://example.test/embed/vid-1',
    contentUrl: 'https://example.test/search/vid-1.m3u8',
  };
  const searchMarkup = { video_object: videoObject, key_moments: [{ name: 'Start', start_offset: 0, end_offset: 30 }] };
  const { lakeview } = fakeClient([json({ data: videoResource('vid-1', { search_listing: true, search_markup: searchMarkup }) })]);
  const video = await lakeview.videos.get('vid-1');
  assert.equal(video.searchListing, true);
  assert.deepEqual(video.searchMarkup?.videoObject, videoObject);
  assert.deepEqual(video.searchMarkup?.keyMoments, [{ name: 'Start', startOffset: 0, endOffset: 30 }]);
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
  const { lakeview } = fakeClient([json({ data, included: [rendition('r-1', '720p'), rendition('r-2', '1080p')] })]);
  const video = await lakeview.videos.get('vid-1');
  assert.deepEqual(video.renditions?.map((item) => [item.id, item.resolutionLabel]), [['r-2', '1080p'], ['r-1', '720p']]);
  assert.equal(video.folder, null);
});

test('a Video reads missing or null attributes as empty and a nullable description as null', async () => {
  const data = videoResource('vid-1', { search_listing: undefined, status: undefined, title: null, description: undefined, custom_fields: null });
  const { lakeview } = fakeClient([json({ data })]);
  const video = await lakeview.videos.get('vid-1');
  assert.equal(video.searchListing, false);
  assert.equal(video.status, '');
  assert.equal(video.title, '');
  assert.equal(video.description, null);
  assert.deepEqual(video.customFields, {});
});

test('an Export Manifest without attributes has no skipped Videos and empty export details', async () => {
  const { lakeview } = fakeClient([json({ data: { id: 'vid-1', type: 'export-manifests' } })]);
  const manifest = await lakeview.exports.manifestForVideo('vid-1');
  assert.deepEqual(manifest.skipped, []);
  assert.deepEqual(manifest.export, { scope: '', tiers: [], expiresInSeconds: 0 });
});

test('a Video answer needs data and an id', async () => {
  const { lakeview } = fakeClient([json({}), json({ data: { type: 'videos' } })]);
  for (const field of ['data', 'id']) {
    await assert.rejects(lakeview.videos.get('vid-1'), { kind: 'missing_field', field, status: 200, retryable: false });
  }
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
  assert.deepEqual((await lakeview.videos.get('vid-1')).availableActions, []);
  const listed = await all(lakeview.folders.list());
  assert.equal(listed[0]!.videosCount, 12);
  // A Folder from a write carries no count.
  assert.equal('videosCount' in (await lakeview.folders.create({ name: 'Webinars' })), false);
});
