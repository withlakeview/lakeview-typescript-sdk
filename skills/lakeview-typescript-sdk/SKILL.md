---
name: lakeview-typescript-sdk
description: 'Use when writing TypeScript or JavaScript that calls Lakeview through the `@withlakeview/sdk` package: uploading a video, listing or changing videos and folders, waiting on an Operation, previewing what a call costs, live streams, exports, stats, or verifying a Lakeview webhook. Also when code imports `@withlakeview/sdk` or `@withlakeview/sdk/node`, or a task says to use the Lakeview SDK from Node, Bun, Deno or Workers. Do NOT use for the PHP, Go or Rust SDKs, or for raw HTTP calls to /api/v1 without the SDK.'
license: MIT
metadata:
  author: withlakeview
---

# Lakeview TypeScript SDK

`@withlakeview/sdk` is the typed client for Lakeview's `/api/v1`. It has no runtime dependencies (built-in `fetch` and Web Crypto) and runs on Node 22+, Bun, Deno and Cloudflare Workers. File access (`openFile`, `directory`) lives only in the `@withlakeview/sdk/node` entry point; in a browser or Worker pass a `File` instead.

Every name below is in the package's own types: when in doubt, read the `.d.ts` in your editor rather than guess a name from another language's SDK.

## Client setup

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_API_TOKEN });
```

Client options: `token`, `baseUrl` (default `https://withlakeview.com/api/v1`, version included), `fetch` (a proxy or a test double), `timeoutMs` (one try of one API request, default 8000), `sleep` (replaces the waits between tries and polls, for tests).

Every part of the API is a property of the client: `apiTokens`, `assets`, `audioTracks`, `capabilities`, `exports`, `fieldSchemas`, `folders`, `imports`, `liveEvents`, `liveStreams`, `operations`, `renditions`, `screenings`, `search`, `stats`, `team`, `testAccounts`, `uploads`, `videos`, `webhookEndpoints`.

Every method takes, as its last argument, per-call `RequestOptions`: `signal` (an `AbortSignal`), `traceId` and `idempotencyKey`.

Field names are camelCase in requests and answers (`folderId`, `viewerWatermark`, `pollAfterSeconds`); the SDK converts to the API's snake_case. In an answer a field with no value is `null`; in a request leave a field out to keep it, pass `null` to clear it.

## No token yet: test accounts

`testAccounts.create()` needs no token and returns a `TestAccount` with `token`, `expiresAt` and `claimUrl`.

```ts
const account = await new Lakeview().testAccounts.create();
const client = new Lakeview({ token: account.token });
console.log('Open to keep the account:', account.claimUrl);
```

A test account lasts 12 hours. Its videos carry a TEST mark and play only in embeds on localhost. The person you work for opens the claim link to keep it as a free team; otherwise it is deleted with its videos. Show them the link.

## Uploads

`uploads.start(file, options)` creates the Upload Session, sends every part to storage and finalizes it. `file` is an `UploadSource`: `openFile(path)` on Node, or a `File`/`Blob` with a name.

```ts
import { openFile } from '@withlakeview/sdk/node';

const upload = await lakeview.uploads.start(await openFile('intro.mp4'), {
  folderId: '7',
  sourceMetadata: { durationSeconds: 612 },
  onSession: (session) => console.log('resume with', session.id),
  onProgress: ({ bytesUploaded, totalBytes, partsCompleted, totalParts }) => {
    console.log(`${bytesUploaded}/${totalBytes} bytes, part ${partsCompleted}/${totalParts}`);
  },
});
if (upload.video) console.log(upload.video.id, upload.video.status);
```

- `UploadResult` is `{ session, video, complete }`. `video` is `null` and `complete` is `false` only when `onProgress` returned `false` to pause.
- Continue a paused or failed upload with `uploads.resume(uploadSessionId, file, options)`; keep the id from `onSession`.
- `contentType` is needed only when the file ending is not mp4, webm, mov, qt, mkv or ts.
- Other upload calls: `uploads.get(id)`, `uploads.cancel(id)`, `uploads.checkDuplicate({ contentHash })` (a SHA-256 hex digest).

### Waiting for the video

An upload returns once the file is in; Lakeview then processes it. Poll `videos.get()` until `status` is no longer `pending` or `processing`:

```ts
let video = await lakeview.videos.get(videoId);
while (video.status === 'pending' || video.status === 'processing') {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  video = await lakeview.videos.get(video.id);
}
```

## Operations

Long work (`videos.reprocess`, `videos.retryFailed`, `videos.replaceSource`) returns an `Operation` at once. Wait on it with `operations.wait()`, which polls at the pace the server asks for (`pollAfterSeconds`) and returns the Operation once it has `succeeded`.

```ts
const started = await lakeview.videos.reprocess(videoId);
const done = await lakeview.operations.wait(started.id, { maxPolls: 300 });
console.log(done.status, done.progress.percentage);
```

- `operations.wait()` throws `OperationFailedError` when the Operation ends `failed` or `cancelled` (`errorClass`, `errorReason`), and `OperationTimedOutError` after `maxPolls` polls (default 600).
- `operations.track(operationOrId)` returns an `OperationHandle` and sends nothing: `handle.refresh()` polls once, `handle.wait(options)` blocks, `handle.latest` holds the last answer.
- `operations.cancel(id)` cancels one. `Operation.statusReason` says why queued work waits (`awaiting_capacity`, ...), so a poll that stays at 0% is not mistaken for a stuck one.
- URL imports are not Operations: `imports.createFromUrl({ url })` returns an `Import`; poll it with `imports.get(id)`. `imports.retry(id)` fetches a finished Import's failed files again.

## Cost previews (dry runs)

Calls that cost money have a `preview*` twin that sends the request as a dry run and returns an `OperationCost`, starting nothing:

| Preview | Same arguments as |
|---|---|
| `uploads.preview(file, { contentType })` | `uploads.start` |
| `videos.previewReprocess(videoId)` | `videos.reprocess` |
| `videos.previewRetryFailed(videoId)` | `videos.retryFailed` |
| `videos.previewRetranscribe(videoId, params)` | `videos.retranscribe` |
| `videos.previewTranscribeAnyway(videoId)` | `videos.transcribeAnyway` |
| `videos.previewRequestCaptionTranslations(videoId, params)` | `videos.requestCaptionTranslations` |

```ts
import { openFile } from '@withlakeview/sdk/node';

const cost = await lakeview.uploads.preview(await openFile('intro.mp4'));
if (cost.verdict === 'denied') throw new Error(`Lakeview would refuse it: ${cost.reason}`);
console.log(cost.wouldIncurOverage, cost.estimatedCost, cost.meters);
```

`verdict` is `allowed`, `allowed_with_overage` or `denied`; `reason` is set only when denied; `estimatedCost` is in whole cents (or `null`); `meters` lists `meter`, `estimatedQuantity` and `unit`. Check it before a large upload instead of hitting the quota mid-transfer.

## Errors

Every error the SDK throws extends `LakeviewError` and has a `kind`. Branch on `instanceof` and `kind`, never on the message.

```ts
import { ApiError } from '@withlakeview/sdk';

try {
  await lakeview.videos.get(videoId);
} catch (error) {
  if (error instanceof ApiError && error.kind === 'resource_not_found') {
    console.log('No such video.');
  } else if (error instanceof ApiError) {
    console.error(error.code, error.status, error.remediation, 'trace id', error.traceId);
    throw error;
  } else {
    throw error;
  }
}
```

`ApiError` is an error answer from the API. Its `kind` is the API error code (`validation_failed`, `unauthenticated`, `forbidden`, `missing_ability`, `team_blocked`, `resource_not_found`, `rate_limited`, `storage_quota_exceeded`, `feature_not_on_plan`, `allowance_exceeded`, `overage_budget_exceeded`, `provider_budget_exhausted`, `idempotency_key_reused`, `idempotency_conflict_in_flight`, `live_stream_state_conflict`, `conflict`, `service_unavailable`, `server_error`, the `live_*` codes, ...) or `unknown`. It carries `code`, `status`, `category`, `title`, `detail`, `remediation`, `retryable`, `retryAfterSeconds`, `docsUrl`, `cost` (the `OperationCost` sent with a quota or budget denial, else `null`), `errors` (one entry per refused field on a validation failure) and `traceId`.

Other errors, by class: `TransportError` (no answer on any try; has `traceId`), `MissingFieldError` (an answer left out a field the API always sends; the write may have succeeded, so read the resource again before repeating it), `ListPagingError` (a list changed while it was read; call it again when `retryable`), `OperationFailedError`, `OperationTimedOutError`, `UnexpectedOperationStatusError`, `StorageError` (a part or download failed at storage), `UnsafeExportKeyError`, `ExportManifestMissingError`, `ExportObjectMissingError`, `InvalidArgumentError` (bad input refused before anything is sent: an empty, `.` or `..` id, a trace id that is no ULID, a bad idempotency key).

## Retries, trace ids and idempotency

- An API request is tried up to 3 times when the API marks the error retryable (or, with no word from it, a 429 or 5xx) and when no answer arrives. The SDK waits as the server asks (`Retry-After`), at most 300 seconds. Only the last failure is thrown. Do not wrap calls in your own retry loop.
- Every write carries an `Idempotency-Key` the SDK makes, the same on every try, so a retry never applies a change twice. To repeat a write safely from a new call or another process, pass your own: `{ idempotencyKey: 'order-42-upload' }` (1 to 255 printable ASCII characters).
- Every API request carries `X-Trace-Id`. A failed call has it in `error.traceId` and at the end of the message, `(trace id <id>)`: quote it to Lakeview support. To tie a call to your own logs pass `{ traceId }`; it must be a ULID or the call throws `InvalidArgumentError`. All requests of one SDK call (an upload, a wait, a list) share one trace id.

```ts
await lakeview.videos.get(videoId, undefined, { traceId: '01JQ8Z5K3V9X2M4N6P8R0T1W3Y' });
await lakeview.videos.reprocess(videoId, { idempotencyKey: `reprocess-${videoId}` });
```

## Lists and pagination

List methods return a `List<T>`: an async iterable that asks for the next page as you loop. `toArray()` reads every item. Nothing is requested until the first item is asked for.

```ts
for await (const video of lakeview.videos.list({ folderId: '7', tags: ['onboarding'] })) {
  console.log(video.id, video.title);
}
const folders = await lakeview.folders.topLevel().toArray();
const page = await lakeview.videos.page(2, { search: 'webinar' }); // { videos, page, lastPage, total, readyTotal }
```

`videos.list` takes `folderId` (`null` for videos in no folder), `includeSubfolders`, `tags`, `customFieldsMissing`, `notMatchingFields` and `search`. A page-numbered list that shrinks while it is read is read again from the start, so nothing is handed out before the last page is in; if it keeps changing you get a retryable `ListPagingError`.

## Webhook verification

Lakeview signs each delivery with HMAC-SHA256 of the raw body in the `Signature` header. Verify the raw bytes before parsing JSON.

```ts
import { verifiedWebhookBody } from '@withlakeview/sdk';

export async function handle(request: Request, secret: string): Promise<Response> {
  const body = await verifiedWebhookBody(request, secret);
  if (body === null) return new Response('Forbidden', { status: 403 });
  const delivery = JSON.parse(body) as { event: string };
  console.log(delivery.event);
  return new Response(null, { status: 204 });
}
```

When your framework hands you the raw body another way, use `verifyWebhookSignature(body, signatureHeader, secrets)` (returns a `Promise<boolean>`). Both accept a list of secrets: pass `[newSecret, oldSecret]` while rotating, because deliveries queued before the rotation carry the old signature. The signature covers only the body, so a delivery sent twice passes twice: make the handler ignore an event it has already handled.

Manage endpoints with `webhookEndpoints.create({ url, subscriptions })` (the answer is the only one with the signing secret), `get`, `list`, `update` (send the full state), `rotateSecret`, `delete`, `deadLetters`, `replayDeadLetter` and `deliveryAttempts`. `subscriptions` take events such as `video.created` or a family such as `video.*`; the `WebhookSubscription` type lists them all.

## Quick reference

```ts
import { directory } from '@withlakeview/sdk/node';

const video = await lakeview.videos.get(videoId, { include: ['renditions', 'assets'] });
await lakeview.videos.update(videoId, { title: 'Launch', tags: video.tags }); // title and tags are required: update replaces them
await lakeview.videos.moveToFolder(videoId, { folderId: null });
const link = await lakeview.videos.createWatchLink(videoId, { expiry: '7d', label: 'Client' }); // link.url is shown only here
const playback = await lakeview.videos.playback(videoId, { viewerRef: 'user-42' });
const folder = await lakeview.folders.create({ name: 'Drafts' });
const found = await lakeview.search.query({ q: 'pricing', language: 'en' });
const rows = await lakeview.stats.dailyRows({ changedSince: '2026-11-20T02:00:00Z' }).toArray();
const exported = await lakeview.exports.video(videoId, directory('backup'), { tiers: ['renditions'] });
const stream = await lakeview.liveStreams.reserve({ title: 'Town hall' }); // stream.ingest.streamKey is shown only here
console.log(video.title, link.url, playback, folder.id, found, rows.length, exported.downloadedKeys, stream.id);
```

- `videos`: `list`, `page`, `get`, `create`, `update`, `delete`, `archive`, `moveToFolder`, `renditions`, `playback`, `reprocess`, `retryFailed`, `replaceSource`, `transcript`, `correctTranscript`, `exportTranscript`, `retranscribe`, `transcribeAnyway`, `requestCaptionTranslations`, `replaceChapters`, `tags`, `renameTag`, `deleteTag`, `watchLinks`, `createWatchLink`, `revokeWatchLink`, `publicLink`, `turnOnPublicLink`, `turnOffPublicLink`, and the `preview*` calls above.
- `folders`: `list`, `topLevel`, `inside`, `get`, `create`, `update`, `move`, `delete`, `shareLinks`, `createShareLink`, `revokeShareLink`.
- `liveStreams`: `reserve`, `meeting`, `get`, `list`, `goLive`, `end`, `playback`, `hostPreviewGrant`, `updateScheduledStart`, `updateCustomFields`, `linkRecording`, `markNoRecording`, `restreamDestinations`, `addRestreamDestination`, `changeRestreamDestination`, `removeRestreamDestination`.
- `liveEvents` (webinars): `list`, `get`, `create` (an `encoder` event's `meta.ingest.streamKey` is shown only here), `update`, `reschedule`, `cancel`, `registrations`, `createRegistration` (`notify: false` sends no email), `getRegistration`, `deleteRegistration`, `createGuestLink`, `revokeGuestLink`.
- `screenings`: `create`, `list`, `get`, `update`, `cancel`, `playback`, `hlsLinks`, `createHlsLink`, `revokeHlsLink`.
- `exports`: `video(videoId, destination, { tiers })`, `library(destination, options)` (creates and waits for a whole-library Export), `manifestForVideo(videoId)`. `directory(path)` from `@withlakeview/sdk/node` is a destination; any object with `write(key, body)` is one too.
- `stats`: `dailyRows`, `liveRows`, `viewers` (cursor-paged `List`s), `totals(videoId)`.
- `team`: `usage`, `storage`, `embedOrigins`, `addEmbedOrigin`, `removeEmbedOrigin`, `overageBudget`, `updateOverageBudgetCents`.
- Also `assets` (`attach`, `update`, `get`, `delete`, `forVideo`), `audioTracks` (`upload`, `update`), `renditions.get`, `imports`, `search.query`, `fieldSchemas.list`, `apiTokens` (`list`, `revoke`), `capabilities.list`.

## Testing code that uses the SDK

Pass your own `fetch`; no network is used.

```ts
const fake = new Lakeview({
  token: 'test',
  fetch: async () => Response.json({ data: [], meta: { last_page: 1, total: 0 } }),
});
console.log(await fake.videos.list().toArray()); // []
```

## When this is not enough

- API reference and guides: `https://withlakeview.com/docs`; machine-readable index: `https://withlakeview.com/docs/llms.txt`. The live API wins over this file on any disagreement.
- `(await lakeview.capabilities.list()).data` is what this token can do and which meters each operation counts against; `meta.plan` says whether the Plan has webinars and the Studio. Read it before driving an unfamiliar team.
