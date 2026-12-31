# Lakeview TypeScript SDK

The TypeScript client for the [Lakeview](https://withlakeview.com) video API. Upload videos, manage your library, run live streams and receive webhooks, with every call and answer typed. It has one method for each operation of the API, named as the API names it, and little else: sending a file in parts, reading a list page by page, retries, one error type and the webhook signature check.

## Install

```sh
npm install @withlakeview/sdk
```

It needs Node 22 or newer, Bun, Deno or Cloudflare Workers. It is an ES module with no dependencies, and its types need TypeScript 5 or newer.

## Quick start

Save this as `quickstart.mjs`, next to a video named `intro.mp4`:

```ts
import { Lakeview } from '@withlakeview/sdk';
import { openFile } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_API_TOKEN });

// Upload the file. The SDK splits it into parts and finishes the upload.
const upload = await lakeview.uploads.start(await openFile('intro.mp4'), 'video/mp4');

// Lakeview now processes the video. Ask every two seconds until it is done.
let video = await lakeview.videos.get(upload.video.id);
while (video.status === 'pending' || video.status === 'processing') {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  video = await lakeview.videos.get(video.id);
}

console.log(video.id, video.title, video.status);
```

Run it with an API token from the Lakeview dashboard. It prints the video's id, its title and `ready`.

```sh
LAKEVIEW_API_TOKEN=<your token> node quickstart.mjs
```

## No account yet?

Ask for a test account. The call needs no token: in the quick start, put these lines in place of the one that makes the client.

```ts
const account = await new Lakeview().testAccounts.create();
const lakeview = new Lakeview({ token: account.token });
console.log('Keep this account:', account.claimUrl);
```

A test account lasts 12 hours. Its videos carry a TEST mark and play only in embeds on localhost. Open the claim link to keep the account as a free team; otherwise it is deleted with its videos.

## Common tasks

These snippets use the `lakeview` client from the quick start. `videoId` is the id of one of your videos.

### List videos

A list method returns a `List`: loop over it with `for await`. It reads every page for you.

```ts
for await (const video of lakeview.videos.list()) {
  console.log(video.id, video.title, video.status);
}
```

### Get related resources in the same call

Pass `include` to a call that answers with a Video or a Folder, and the related resources come back on the answer. Your editor shows which names each call takes.

```ts
const withFiles = await lakeview.videos.get(videoId, { include: ['renditions', 'folder'] });
console.log(withFiles.folder?.name, withFiles.renditions?.map((rendition) => rendition.resolutionLabel));
```

### Show upload progress

`uploads.start()` takes the file and its content type, and `onProgress` is called after each part.

```ts
import { openFile } from '@withlakeview/sdk/node';

const upload = await lakeview.uploads.start(await openFile('intro.mp4'), 'video/mp4', {
  onProgress: ({ bytesUploaded, totalBytes }) => {
    console.log(`${bytesUploaded} of ${totalBytes} bytes`);
  },
});
```

In a browser or a Worker, pass a `File` in place of `openFile()`.

### Continue an upload that failed

If `uploads.start()` throws a `LakeviewError` after creating the Upload Session, the id is in `error.uploadSessionId`. If finalizing the upload timed out or the SDK could not read the answer, the Video may already exist. Check the session with `await lakeview.uploads.get(id)` first.

- If `session.status` is `completed`, use `session.videoId`. Lakeview rejects `resume()` on a completed session with HTTP 409 (`conflict`).
- If `session.status` is `uploading`, call `lakeview.uploads.resume(id, file)`. It sends only the parts Lakeview still needs.

You can also create the Upload Session yourself and keep its id before sending the file. To replace an existing Video's Source, add `replaceVideoId: videoId` to the `uploads.createSession()` arguments below.

```ts
import { openFile } from '@withlakeview/sdk/node';

const file = await openFile('intro.mp4');
const session = await lakeview.uploads.createSession({ fileName: file.name, fileSize: file.size, contentType: 'video/mp4' });
console.log('Keep this id:', session.id);
const finished = await lakeview.uploads.resume(session.id, file);
console.log(finished.video.id);
```

### Handle an error

The SDK throws one error type, `LakeviewError`. Its `kind` says what happened. For an error answer from the API, `kind` is the API's error code, `status` is the HTTP status, and `errors` names each field a failed validation refused.

```ts
import { LakeviewError } from '@withlakeview/sdk';

try {
  const video = await lakeview.videos.get(videoId);
  console.log(video.title);
} catch (error) {
  if (error instanceof LakeviewError && error.kind === 'resource_not_found') {
    console.log('No such video.');
  } else {
    throw error;
  }
}
```

Every kind and what the error carries is in [errors.ts](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/src/errors.ts).

### Go live

`reserve()` returns the address and the stream key for your encoder. Only this answer has the key, so store it.

```ts
const stream = await lakeview.liveStreams.reserve({ title: 'Town hall' });
console.log(stream.ingest.serverUrl, stream.ingest.streamKey);

// Once your encoder is sending, open the stream to viewers.
await lakeview.liveStreams.goLive(stream.id);
console.log('Watch at', stream.watchUrl);
```

### Run a webinar

A Live Event is a webinar with its own page, where people sign up with a form. Create it, add people yourself if they signed up elsewhere, and see afterwards who watched.

```ts
const event = await lakeview.liveEvents.create({ source: 'encoder', title: 'Product launch', scheduledStartAt: '2027-01-20T15:00:00Z' });
console.log(event.pageUrl);
// An encoder event comes with its server address and stream key, in this answer only.
console.log(event.ingest?.serverUrl, event.ingest?.streamKey);

// Each person gets their own join link, shown only in the answer that adds them.
// Lakeview emails it to them unless you pass notify: false.
const registration = await lakeview.liveEvents.createRegistration(event.id, { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' });
console.log(registration.joinUrl);

// After the event, each registration says who attended and for how long.
for await (const person of lakeview.liveEvents.registrations(event.id)) {
  console.log(person.email, person.attended, person.minutesWatched);
}
```

Share PDFs with the viewers of an event. A file added before the event is seen by your Team only, until you share it once the event is live. A file added while the event is live, or after it, is shared straight away.

```ts
import { openAsBlob } from 'node:fs';

// liveEventId is the id of your event.
const form = new FormData();
form.append('file', await openAsBlob('slides.pdf'), 'slides.pdf');
const slides = await lakeview.liveEvents.addFile(liveEventId, form);

// Once the event is live:
await lakeview.liveEvents.shareFile(liveEventId, slides.id);

for await (const file of lakeview.liveEvents.files(liveEventId)) {
  console.log(file.name, file.isShared, file.opensCount);
}
```

`replaceFile()` puts a new version in the place of a file, and `deleteFile()` removes it. Lakeview checks each file for viruses before it saves it.

`update()`, `reschedule()` and `cancel()` change a scheduled event. A `studio` event takes guest speakers backstage through `createGuestLink()`, and `revokeGuestLink()` turns the link off. The `live_event.*`, `registration.created` and `registration.cancelled` webhooks tell you when an event is scheduled, starts, ends, is cancelled or has its replay ready, and when someone signs up or cancels.

### Wait for an operation

Long work, such as `videos.reprocess()`, answers at once with an Operation. Read it again with `operations.get()` until its status is no longer `queued` or `running`; `pollAfterSeconds` is how long the API asks you to wait.

```ts
let operation = await lakeview.videos.reprocess(videoId);
while (operation.status === 'queued' || operation.status === 'running') {
  await new Promise((resolve) => setTimeout(resolve, (operation.pollAfterSeconds ?? 2) * 1000));
  operation = await lakeview.operations.get(operation.id);
}
console.log(operation.status, operation.error?.reason);
```

`exports.create()` and `imports.createFromUrl()` are polled the same way, with `exports.get()` and `imports.get()`.

### Export a video

`exports.manifestForVideo()` lists a video's stored files, each with a `key` and a `url` that works for a limited time. Download each `url` with `fetch` and store it under its `key`. `exports.create()` starts the same for your whole library; its `manifest` is filled once the export has succeeded.

```ts
const manifest = await lakeview.exports.manifestForVideo(videoId);
for (const object of manifest.objects) {
  const file = await fetch(object.url);
  console.log(object.key, object.kind, file.headers.get('content-length'));
}
```

If a Video in `manifest.skipped` has the reason `trim_pending`, read the export again once the Video's cut plays.

### Receive a webhook

`verifyWebhook()` says whether a delivery is signed with your endpoint's secret. Give it the body exactly as it arrived, before any JSON parsing, and the two signature headers.

```ts
import { verifyWebhook } from '@withlakeview/sdk';

export default {
  async fetch(request: Request, env: { LAKEVIEW_WEBHOOK_SECRET: string }): Promise<Response> {
    const body = await request.text();
    const signatures = { signature: request.headers.get('Signature'), timestampedSignature: request.headers.get('Lakeview-Signature') };
    if (!(await verifyWebhook(body, signatures, env.LAKEVIEW_WEBHOOK_SECRET))) return new Response('Forbidden', { status: 403 });

    const delivery = JSON.parse(body) as { event: string };
    console.log(delivery.event);
    return new Response(null, { status: 204 });
  },
};
```

Lakeview signs each delivery twice, with the same secret:

- `Lakeview-Signature` carries the time of sending and a signature over that time and the body. The SDK refuses it when the time is more than 5 minutes from your server's clock, earlier or later. So a delivery that someone captured stops passing 5 minutes after Lakeview sent it. Keep your server's clock right. `{ toleranceSeconds: 120 }` as the fourth argument sets another limit.
- `Signature` is a signature over the body alone. It carries no time, so it passes for ever.

Lakeview sends `Lakeview-Signature` with every delivery. When present, that header alone decides whether the delivery passes. The SDK refuses a delivery without it by default because a delivery without a signed time could be a captured one sent again.

If a proxy drops `Lakeview-Signature` or your test fixtures include only `Signature`, pass `{ requireTimestamp: false }` as the fourth argument until you fix the proxy or fixtures. This option will be removed in a later release.

Lakeview plans to stop sending the body-only `Signature` header. It will give notice first; no date is set.

Inside the 5 minutes a captured delivery still passes, and Lakeview itself can deliver an event twice. So keep the `meta.event_id` of each event you handle, and ignore one you have seen.

`verifyWebhookSignature(body, signature, secret)` checks the `Signature` header alone and gives no protection against a replay.

### Everything else

Folders, search, screenings, imports and stats work the same way. Each is a property of the client, and your editor shows every method with its documentation.

## Good to know

### Retries

A request is tried up to 3 times when the API says the error can be retried, or when no answer arrives. Every write carries one idempotency key across its tries, so a retry never applies a change twice. Only the last failure is thrown.

### What a call would cost

A call that costs money has a twin whose name ends in `DryRun`, such as `videos.reprocessDryRun()`. It takes the same arguments, starts nothing and returns a `CostEstimate`.

### Optional and null fields

If an older Lakeview leaves out a field the API always sends or sends it as `null`, the call succeeds. A nullable field reads as `null`. Other fields read as their type's empty value, such as `false` for a Video's `searchListing` or `[]` for an Export Manifest's `skipped`. A closed set of words such as a Video's `status` reads as `''`, a value outside its declared union. The same rule applies inside nested objects.

Only an answer without required `data`, a resource without `id` or a list page without its paging fields gives `missing_field`. The SDK does not retry the call. A write may already have taken effect.

In a request, leave a field out to keep it as it is, and pass `null` to clear it.

```ts
await lakeview.screenings.update(screeningId, { title: 'Launch day', label: null });
```

### Credentials in your logs

Some answers hold a credential: a test account's token, a stream key, a webhook signing secret, a person's join link, a signed playback address. When you print such an answer with `console.log` on Node, Bun or Deno, the SDK prints `[hidden]` in place of the credential, so it does not end up in your logs by accident. The field itself is unchanged: `account.token` reads the token, and `JSON.stringify(account)` writes it.

### Client options

| Option | Purpose |
|---|---|
| `token` | Your API token. Without it the API answers 401. |
| `baseUrl` | The API address, version included. Defaults to `https://withlakeview.com/api/v1`. |
| `fetch` | Used in place of the runtime's own `fetch`, for a proxy or a test. |
| `timeoutMs` | How long one try of an API request may take. Defaults to 8000 for ordinary GETs, 30000 for writes and export GETs, and 300000 for requests carrying a file. A value you set holds for every API request, so set at least 30000 if you upload. |
| `sleep` | Used in place of a real wait between tries, for a test. |

Each call also takes its own options as the last argument: `signal` to stop it, and `idempotencyKey` to repeat a write safely from another process. The few writes Lakeview reads no key for, such as making a test account, ignore it, and an upload in parts takes none. A call that takes parameters takes them before the options, so `videos.reprocess(videoId, undefined, { signal })` passes options and no parameters.

### Testing your app

Pass your own `fetch` to answer the SDK's requests in a test. No network is used.

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({
  token: 'test',
  fetch: async () => Response.json({ data: [], meta: { last_page: 1, total: 0 } }),
});
for await (const video of lakeview.videos.list()) console.log(video.id); // prints nothing: the list is empty
```

## For coding agents

Install the SDK's agent skill into your project with `npx skills add withlakeview/lakeview-typescript-sdk`.

## Documentation

- API reference: [withlakeview.com/docs/api](https://withlakeview.com/docs/api)
- All docs: [withlakeview.com/docs](https://withlakeview.com/docs)

## Versioning and support

Releases follow [Semantic Versioning](https://semver.org) and are listed in the [changelog](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/CHANGELOG.md). While the version is 0.x, a breaking change raises the minor version, so a `^` range takes fixes and new features only.

Report a bug or ask a question in [GitHub issues](https://github.com/withlakeview/lakeview-typescript-sdk/issues). For your Lakeview account, write to support@withlakeview.com.

## Development

```sh
npm install
npm run q    # types, tests, the snippets in this file, and the package
```

## Licence

MIT. See [LICENSE](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/LICENSE).
