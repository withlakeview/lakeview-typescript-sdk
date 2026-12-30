// A run against a real Lakeview, for a maintainer to see the SDK work end to
// end: a test account, upload a small file, read, list, poll an Operation, delete;
// then a Live Event: create it, add a registration, read it, cancel.
//
//   LAKEVIEW_BASE_URL=https://lakeview.test/api/v1 node test/live/real-run.ts <video file>
//
// Without LAKEVIEW_API_TOKEN it asks the API for a test account and uses its key.
// The key is never printed. Not part of `npm test`: it needs a server.
import { Lakeview, LakeviewError } from '../../src/index.ts';
import { openFile } from '../../src/node.ts';
import { all } from '../support/fake.ts';

const baseUrl = process.env.LAKEVIEW_BASE_URL;
const path = process.argv[2];
if (!baseUrl || !path) {
  console.error('usage: LAKEVIEW_BASE_URL=<address>/api/v1 node test/live/real-run.ts <video file>');
  process.exit(2);
}

let failed = 0;
// A step that fails is tried again after a pause: a test account's key cannot
// be read a second time, so the run must not end on a passing hiccup.
async function step<T>(name: string, run: () => Promise<T>, show: (value: T) => string, tries = 1): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      const value = await run();
      console.log(`ok    ${name}: ${show(value)}`);
      return value;
    } catch (error) {
      const detail = error instanceof LakeviewError ? `${error.status ?? ''} ${error.kind}: ${error.message}`.trim() : String(error);
      console.log(`${attempt < tries ? 'again' : 'FAIL '} ${name}: ${detail}`);
      if (attempt >= tries) {
        failed++;
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}

let token = process.env.LAKEVIEW_API_TOKEN;
if (!token) {
  const account = await step('testAccounts.create', () => new Lakeview({ baseUrl }).testAccounts.create(), (created) => `test account ${created.id}, expires ${created.expiresAt}`);
  token = account?.token;
}
if (!token) process.exit(1);
const lakeview = new Lakeview({ baseUrl, token });
// The API wants both ends of a date range, or neither.
// Daily Rows only covers finished days, so the range ends yesterday.
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

const upload = await step(
  'uploads.start',
  async () => lakeview.uploads.start(await openFile(path), 'video/mp4'),
  (result) => `session ${result.session.id} (${result.session.totalParts} parts), video ${result.video.id}`,
);
const videoId = upload?.video?.id;
if (videoId) {
  await step('videos.get', () => lakeview.videos.get(videoId), (video) => `"${video.title}" status ${video.status}, ${video.fileSize} bytes`);
  await step('videos.update', () => lakeview.videos.update(videoId, { title: 'SDK real run', tags: ['sdk-real-run'] }), (video) => `title "${video.title}", tags ${video.tags.join(',')}`);
  await step('videos.list', () => all(lakeview.videos.list()), (videos) => `${videos.length} videos, ours listed: ${videos.some((video) => video.id === videoId)}`);
  await step('stats.dailyRows', () => all(lakeview.stats.dailyRows({ from: yesterday, to: yesterday })), (rows) => `${rows.length} rows`);
  // A Video cannot be reprocessed while its first processing is still running.
  await step(
    'processing to end',
    async () => {
      for (let poll = 1; ; poll++) {
        const video = await lakeview.videos.get(videoId);
        if (['completed', 'failed', 'partial'].includes(String(video.processingStatus))) return video;
        if (poll >= 60) throw new Error(`processing was still ${video.processingStatus} after ${poll} polls`);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    },
    (video) => `processing ${video.processingStatus}, status ${video.status}`,
  );
  const operation = await step('videos.reprocess', () => lakeview.videos.reprocess(videoId), (started) => `operation ${started.id} (${started.type}) ${started.status}`, 8);
  if (operation) {
    await step(
      'operations.get until it ends',
      async () => {
        for (let poll = 1; ; poll++) {
          const read = await lakeview.operations.get(operation.id);
          if (read.status !== 'queued' && read.status !== 'running') return read;
          if (poll >= 90) throw new Error(`the operation was still ${read.status} after ${poll} polls`);
          await new Promise((resolve) => setTimeout(resolve, (read.pollAfterSeconds ?? 2) * 1000));
        }
      },
      (done) => `operation ${done.id} ${done.status}`,
    );
  }
  await step('videos.delete', () => lakeview.videos.delete(videoId), () => 'deleted');
  await step('videos.get after delete', () => lakeview.videos.get(videoId).then(
    () => { throw new Error('the deleted video is still there'); },
    (error) => { if (error instanceof LakeviewError && error.kind === 'resource_not_found') return error; throw error; },
  ), (error) => `${error.status} ${error.kind}`);
}

// A Live Event a day ahead, with one person signed up who gets no email.
const startAt = new Date(Date.now() + 86_400_000).toISOString();
const event = await step('liveEvents.create', () => lakeview.liveEvents.create({ source: 'encoder', title: 'SDK real run', scheduledStartAt: startAt }), (created) => `event ${created.id} ${created.state}, stream key shown: ${created.ingest !== null}`);
if (event) {
  const registration = await step(
    'liveEvents.createRegistration',
    () => lakeview.liveEvents.createRegistration(event.id, { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', notify: false }),
    (added) => `registration ${added.id}, join link given: ${added.joinUrl !== ''}`,
  );
  if (registration) {
    await step('liveEvents.getRegistration', () => lakeview.liveEvents.getRegistration(event.id, registration.id), (read) => `${read.email}, attended ${read.attended}`);
    await step('liveEvents.registrations', () => all(lakeview.liveEvents.registrations(event.id)), (people) => `${people.length} registered, ours listed: ${people.some((person) => person.id === registration.id)}`);
  }
  await step('liveEvents.cancel', () => lakeview.liveEvents.cancel(event.id), (cancelled) => `event ${cancelled.id} ${cancelled.state}`);
}

console.log(failed === 0 ? 'real run: every step passed' : `real run: ${failed} steps failed`);
process.exit(failed === 0 ? 0 : 1);
