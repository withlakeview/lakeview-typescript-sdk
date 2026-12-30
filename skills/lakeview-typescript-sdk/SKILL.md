---
name: lakeview-typescript-sdk
description: 'Use when writing TypeScript or JavaScript that calls Lakeview through the `@withlakeview/sdk` package: uploading a video, listing or changing videos and folders, polling an Operation, asking what a call would cost, live streams, exports, stats, or verifying a Lakeview webhook. Also when code imports `@withlakeview/sdk` or `@withlakeview/sdk/node`, or a task says to use the Lakeview SDK from Node, Bun, Deno or Workers. Do NOT use for the PHP, Go or Rust SDKs, or for raw HTTP calls to /api/v1 without the SDK.'
license: MIT
metadata:
  author: withlakeview
---

# Lakeview TypeScript SDK

`@withlakeview/sdk` is the typed client for Lakeview's `/api/v1`. It has no runtime dependencies (built-in `fetch` and Web Crypto) and runs on Node 22+, Bun, Deno and Cloudflare Workers. File access (`openFile`) lives only in the `@withlakeview/sdk/node` entry point; in a browser or Worker pass a `File` instead.

The SDK is plain on purpose: one generated method for each API operation, named as the API names it, plus sending a file in parts, reading a list page by page, retries, one error type and the webhook signature check. There are no helpers that wait, poll or download for you: you get the status and the URLs and write the loop.

Every name below is in the package's own types: when in doubt, read the `.d.ts` in your editor rather than guess a name from another language's SDK.

## Client setup

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_API_TOKEN });
```

Client options: `token`, `baseUrl` (default `https://withlakeview.com/api/v1`, version included), `fetch` (a proxy or a test double), `timeoutMs` (one try of one API request, default 8000, or 30000 to finalize an upload or replace a Source; a value you set holds for every request), `sleep` (replaces the waits between tries, for tests).

Every part of the API is a property of the client: `apiTokens`, `assets`, `audioTracks`, `capabilities`, `exports`, `fieldSchemas`, `folders`, `imports`, `liveEvents`, `liveStreams`, `operations`, `renditions`, `screenings`, `search`, `stats`, `team`, `testAccounts`, `uploads`, `videos`, `viewers`, `webhookEndpoints`.

Every method takes, as its last argument, per-call `RequestOptions`: `signal` (an `AbortSignal`) and `idempotencyKey`. A method with parameters takes them before the options, also when they are optional: `videos.archive(videoId, undefined, { signal })`.

A call that answers with a Video or a Folder takes `include`, a list of the related resources to return on the answer: `videos.get(videoId, { include: ['renditions', 'folder'] })`. On a write, `include` goes in the same object as the body's fields.

A field that holds a credential (`TestAccount.token`, `ingest.streamKey`, `signingSecret`, `joinUrl`, a playback address) prints as `[hidden]` when the answer goes through `console.log` on Node, Bun or Deno. Read the field itself to get the value.

Field names are camelCase in requests and answers (`folderId`, `viewerWatermark`, `pollAfterSeconds`); the SDK converts to the API's snake_case. If an answer leaves out an always-sent field or sends it as `null`, a nullable field reads as `null` and any other field reads as its type's empty value. In a request leave a field out to keep it, pass `null` to clear it.

## No token yet: test accounts

`testAccounts.create()` needs no token and returns a `TestAccount` with `token`, `expiresAt` and `claimUrl`.

```ts
const account = await new Lakeview().testAccounts.create();
const client = new Lakeview({ token: account.token });
console.log('Open to keep the account:', account.claimUrl);
```

A test account lasts 12 hours. Its videos carry a TEST mark and play only in embeds on localhost. The person you work for opens the claim link to keep it as a free team; otherwise it is deleted with its videos. Show them the link.

## Uploads

`uploads.start(file, contentType, options)` creates the Upload Session, sends every part to storage and finalizes it. `file` is an `UploadSource`: `openFile(path)` on Node, or a `File`/`Blob` with a name.

```ts
import { openFile } from '@withlakeview/sdk/node';

const upload = await lakeview.uploads.start(await openFile('intro.mp4'), 'video/mp4', {
  folderId: '7',
  sourceMetadata: { durationSeconds: 612 },
  onProgress: ({ bytesUploaded, totalBytes, partsCompleted, totalParts }) => {
    console.log(`${bytesUploaded}/${totalBytes} bytes, part ${partsCompleted}/${totalParts}`);
  },
});
console.log(upload.video.id, upload.video.status);
```

- `UploadResult` is `{ session, video }`. An upload runs to its end or throws; it has no pause.
- `contentType` is required and sent as it is; its type lists what Lakeview takes. The SDK reads nothing from the file ending.
- To be able to continue an upload that fails, make the session yourself with `uploads.createSession({ fileName, fileSize, contentType })`, keep its id, and send the file with `uploads.resume(uploadSessionId, file, options)`. Call `resume` again with the same id after a failure: it sends only the parts Lakeview does not have.
- Other upload calls: `uploads.get(id)`, `uploads.cancel(id)`, `uploads.checkDuplicate({ contentHash })` (a SHA-256 hex digest).
- `start()` and `resume()` are built on the generated `uploads.createSession`, `uploads.resumeSession` and `uploads.finalize`. Call those yourself only when you send the parts your own way: a created or resumed `UploadSession` has `presignedUrls` (PUT each part there, keep the `ETag`) and `completedParts`; both are `null` on a session read with `uploads.get`.
- `audioTracks.upload(videoId, file, contentType, durationSeconds)` sends an audio file (`'audio/mpeg'`, say) as another audio track, the same way.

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

Long work (`videos.reprocess`, `videos.retryFailed`, `videos.replaceSource`) returns an `Operation` at once. The SDK has no waiting helper: read it again with `operations.get()` until `status` is no longer `queued` or `running`, waiting `pollAfterSeconds` between reads.

```ts
let operation = await lakeview.videos.reprocess(videoId);
for (let poll = 0; (operation.status === 'queued' || operation.status === 'running') && poll < 300; poll++) {
  await new Promise((resolve) => setTimeout(resolve, (operation.pollAfterSeconds ?? 2) * 1000));
  operation = await lakeview.operations.get(operation.id);
}
if (operation.status !== 'succeeded') throw new Error(`The operation ended ${operation.status}: ${operation.error?.reason}`);
console.log(operation.progress.percentage, operation.result?.partial);
```

- `status` is `queued`, `running`, `succeeded`, `failed` or `cancelled`. A failed one has `error.class` and `error.reason`. Nothing is thrown for a failed Operation: check `status`.
- `operations.cancel(id)` cancels one. `statusReason` says why queued work waits (`awaiting_capacity`, ...), so a poll that stays at 0% is not mistaken for a stuck one.
- An Export and a URL import are polled the same way, with their own calls: `exports.create()` then `exports.get(id)`, and `imports.createFromUrl({ url })` then `imports.get(id)`. Both have `status` and `pollAfterSeconds`. `imports.retry(id)` fetches a finished import's failed files again.

## Cost estimates (dry runs)

A call that costs money has a twin whose name ends in `DryRun`. It takes the same arguments, sends the request as a dry run, starts nothing and returns a `CostEstimate`:

`uploads.createSessionDryRun(params)`, `videos.reprocessDryRun(videoId)`, `videos.retryFailedDryRun(videoId)`, `videos.retranscribeDryRun(videoId, params)`, `videos.transcribeAnywayDryRun(videoId)`, `videos.requestCaptionTranslationsDryRun(videoId, params)`.

```ts
const cost = await lakeview.uploads.createSessionDryRun({ fileName: 'intro.mp4', fileSize: 734_003_200, contentType: 'video/mp4' });
if (cost.verdict === 'denied') throw new Error(`Lakeview would refuse it: ${cost.reason}`);
console.log(cost.wouldIncurOverage, cost.estimatedCost, cost.meters);
```

`verdict` is `allowed`, `allowed_with_overage` or `denied`; `reason` is set only when denied; `estimatedCost` is in whole cents (or `null`); `meters` lists `meter`, `estimatedQuantity` and `unit`. Check it before a large upload instead of hitting the quota mid-transfer.

## Errors

The SDK throws one error type, `LakeviewError`. Branch on `instanceof LakeviewError` and `kind`, never on the message.

```ts
import { LakeviewError } from '@withlakeview/sdk';

try {
  await lakeview.videos.get(videoId);
} catch (error) {
  if (error instanceof LakeviewError && error.kind === 'resource_not_found') {
    console.log('No such video.');
  } else if (error instanceof LakeviewError) {
    console.error(error.kind, error.status, error.remediation, error.errors);
    throw error;
  } else {
    throw error;
  }
}
```

For an error answer from the API, `kind` is the API error code (`validation_failed`, `unauthenticated`, `forbidden`, `missing_ability`, `team_blocked`, `resource_not_found`, `rate_limited`, `storage_quota_exceeded`, `feature_not_on_plan`, `allowance_exceeded`, `overage_budget_exceeded`, `overage_limit_reached`, `provider_budget_exhausted`, `idempotency_key_reused`, `idempotency_conflict_in_flight`, `live_stream_state_conflict`, `conflict`, `service_unavailable`, `server_error`, the `live_*` codes, ...) or `unknown` for a code the SDK does not know; `code` always has the server's own text. The error carries `code`, `status`, `category`, `title`, `detail`, `remediation`, `retryable`, `retryAfterSeconds`, `docsUrl`, `errors` (one entry per refused field on a validation failure, with `pointer` or `parameter`) and `body` (the answer as it was parsed, for anything else the server sent).

The SDK's own kinds:

- `transport`: no answer arrived on any try.
- `missing_field`: an answer lacks required `data`, a resource lacks `id` or a list page lacks a paging field. Check `field` for its name. The write may have succeeded, so read the resource again before repeating it.
- `list_paging`: a list could not be read whole. When `retryable` is true it changed while it was read: call it again.
- `storage`: an upload part failed at storage.
- `invalid_argument`: bad input refused before anything is sent, such as an empty file, an empty id or a bad idempotency key.

## Retries and idempotency

- An API request is tried up to 3 times when the API marks the error retryable (or, with no word from it, a 429 or 5xx) and when no answer arrives. The SDK waits as the server asks (`Retry-After`), at most 300 seconds. Only the last failure is thrown. Do not wrap calls in your own retry loop.
- Every write carries an `Idempotency-Key` the SDK makes, the same on every try, so a retry never applies a change twice. To repeat a write safely from a new call or another process, pass your own: `{ idempotencyKey: 'order-42-upload' }` (1 to 255 printable ASCII characters).

```ts
await lakeview.videos.reprocess(videoId, undefined, { idempotencyKey: `reprocess-${videoId}` });
```

## Lists and pagination

List methods return a `List<T>`: an async iterable that reads every page for you. It has no `toArray()`: loop with `for await`. A cursor list (`stats.dailyRows`, `stats.liveRows`, `stats.viewers`) asks for its next page as you loop; a page-numbered list (`videos.list` and the rest) is read to its end before the first item is handed out. Nothing is requested until the first item is asked for.

```ts
for await (const video of lakeview.videos.list({ folderId: '7', tags: ['onboarding'] })) {
  console.log(video.id, video.title);
}
const folders = [];
for await (const folder of lakeview.folders.list({ parentId: null })) folders.push(folder);
```

`videos.list` takes `folderId` (`null` for videos in no folder), `includeSubfolders`, `tags`, `customFieldsMissing`, `notMatchingFields`, `search`, `status`, `origin` and `customFields`. `tags`, `customFieldsMissing` and `origin` are arrays, sent to the API as one value with commas. There is no call for a single page: narrow a long list with its filters. The one write that answers with many, `videos.requestCaptionTranslations`, is sent when called and returns a promise of an array. A page-numbered list that shrinks while it is read is read again from the start, so nothing is handed out before the last page is in; if it keeps changing you get a retryable `list_paging` error.

## Webhook verification

Lakeview signs each delivery twice with the endpoint's secret: `Lakeview-Signature` (`t=<seconds>,v1=<hex>`, HMAC-SHA256 of the time, a dot and the raw body) and `Signature` (HMAC-SHA256 of the raw body alone). Verify the raw bytes before parsing JSON.

```ts
import { verifyWebhook } from '@withlakeview/sdk';

export async function handle(request: Request, secret: string): Promise<Response> {
  const body = await request.text();
  const signatures = { signature: request.headers.get('Signature'), timestampedSignature: request.headers.get('Lakeview-Signature') };
  if (!(await verifyWebhook(body, signatures, secret))) return new Response('Forbidden', { status: 403 });
  const delivery = JSON.parse(body) as { event: string };
  console.log(delivery.event);
  return new Response(null, { status: 204 });
}
```

`verifyWebhook(body, { signature, timestampedSignature }, secrets, options)` returns a `Promise<boolean>`. It judges a delivery that has `Lakeview-Signature` by that header alone and refuses it when its time is more than 300 seconds from the clock; `options` takes `{ toleranceSeconds, requireTimestamp }`. A delivery without the header is refused unless `requireTimestamp` is `false`; then it passes on `Signature` alone, which a replayed delivery also does. `verifyWebhookSignature(body, signatureHeader, secrets)` checks `Signature` alone and gives no replay protection. All accept a list of secrets: pass `[newSecret, oldSecret]` while rotating. A delivery can arrive twice inside the tolerance: make the handler ignore a `meta.event_id` it has already handled.

Manage endpoints with `webhookEndpoints.create({ url, subscriptions })` (only this answer and that of `rotateSecret` have the signing secret), `get`, `list`, `update` (send the full state), `rotateSecret`, `delete`, `deadLetters`, `replayDeadLetter` and `deliveryAttempts`. `subscriptions` take events such as `video.created` or a family such as `video.*`; the `WebhookSubscription` type lists them all.

## Quick reference

```ts
const video = await lakeview.videos.get(videoId);
await lakeview.videos.update(videoId, { title: 'Launch', tags: video.tags }); // title and tags are required: update replaces them
await lakeview.videos.moveToFolder(videoId, { folderId: null });
const link = await lakeview.videos.createWatchLink(videoId, { expiry: '7d', label: 'Client' }); // link.url is shown only here
await lakeview.videos.updateWatchLink(link.id, { allowsDownload: true }); // the link's address stays the same
const playback = await lakeview.videos.playback(videoId, { viewerRef: 'user-42' });
const folder = await lakeview.folders.create({ name: 'Drafts' });
const found = await lakeview.search.query({ q: 'pricing', language: 'en' }); // found.moments
const rows = lakeview.stats.dailyRows({ changedSince: '2026-11-20T02:00:00Z' }); // a List: read it with for await
const manifest = await lakeview.exports.manifestForVideo(videoId); // manifest.objects: { key, url, kind }
const stream = await lakeview.liveStreams.reserve({ title: 'Town hall' }); // stream.ingest.streamKey is shown only here
console.log(video.title, link.url, playback, folder.id, found.moments.length, manifest.objects.length, stream.id);
for await (const row of rows) console.log(row.id);
```

- `videos`: `list`, `get`, `create`, `update`, `delete`, `archive`, `moveToFolder`, `renditions`, `playback`, `reprocess`, `retryFailed`, `replaceSource`, `transcript`, `correctTranscript`, `exportTranscript`, `retranscribe`, `transcribeAnyway`, `requestCaptionTranslations`, `replaceChapters`, `tags`, `renameTag`, `deleteTag`, `watchLinks`, `createWatchLink`, `updateWatchLink`, `revokeWatchLink`, `publicLink`, `turnOnPublicLink`, `turnOffPublicLink`, and the `DryRun` calls above.
- `folders`: `list` (`{ parentId }`: `null` for the top level, an id for the Folders inside one), `get`, `create`, `update`, `move`, `delete`, `shareLinks`, `createShareLink`, `updateShareLink`, `revokeShareLink`.
- Allow download: a Watch Link and a Folder Share Link are for watching only unless `allowsDownload` is `true`, in `createWatchLink` and `createShareLink` or later with `updateWatchLink` and `updateShareLink`. Then anyone who has the link can save the source file, with no login. It needs a paid plan, and a Watch Link with a `viewerWatermark` cannot have it (`validation_failed`). Turning it off works on every plan, but a download address that someone already got works for up to 24 hours. A revoked or expired link cannot be changed (`conflict`). Some recordings are for watching only through every link.
- `liveStreams`: `reserve`, `meeting`, `get`, `list`, `goLive`, `end`, `playback`, `hostPreviewGrant`, `updateScheduledStart`, `updateCustomFields`, `linkRecording`, `markNoRecording`, `restreamDestinations`, `addRestreamDestination`, `changeRestreamDestination`, `removeRestreamDestination`.
- `liveEvents` (webinars): `list`, `get`, `create` (an `encoder` event's `ingest.streamKey` is shown only here; `ingest` is `null` on every other answer), `update`, `reschedule`, `cancel`, `registrations`, `createRegistration` (`notify: false` sends no email), `getRegistration`, `deleteRegistration`, `sendRegistrationLink` (emails the join link again), `createGuestLink`, `revokeGuestLink`. Files for the viewers (PDF, `FormData` with a `file`): `files`, `addFile`, `shareFile` (once the event is live), `replaceFile`, `deleteFile`.
- `viewers.delete(viewerRef)` removes one person from the record of who watched. It cannot be undone.
- `screenings`: `create`, `list`, `get`, `update`, `cancel`, `playback`, `hlsLinks`, `createHlsLink`.
- `exports`: `manifestForVideo(videoId, params)` returns an `ExportManifest`; `create(params)` starts an Export of the whole library and `get(exportId)` reads it, with its `manifest` once it has `succeeded`. A manifest's `objects` each have a `key` and a short-lived `url`: download them with `fetch`. The SDK has no downloader.
- `stats`: `dailyRows`, `liveRows`, `viewers` (cursor-paged `List`s), `totals(videoId)`.
- `team`: `usage`, `storage`, `embedOrigins`, `addEmbedOrigin`, `removeEmbedOrigin`, `overageBudget`, `updateOverageBudgetCents`.
- `uploads`: `start`, `resume`, `get`, `cancel`, `checkDuplicate`, `createSession`, `createSessionDryRun`, `resumeSession`, `finalize`.
- `audioTracks`: `upload`, `update`, `createUpload`, `finalizeUpload`.
- Also `assets` (`attach`, `update`, `get`, `delete`, `forVideo`), `operations` (`get`, `cancel`), `renditions.get`, `imports` (`createFromUrl`, `get`, `retry`), `search.query`, `fieldSchemas.list`, `apiTokens` (`list`, `revoke`), `capabilities.list`, `testAccounts.create`.

## Testing code that uses the SDK

Pass your own `fetch`; no network is used.

```ts
const fake = new Lakeview({
  token: 'test',
  fetch: async () => Response.json({ data: [], meta: { last_page: 1, total: 0 } }),
});
for await (const video of fake.videos.list()) console.log(video.id); // prints nothing: the list is empty
```

## When this is not enough

- API reference and guides: `https://withlakeview.com/docs`; machine-readable index: `https://withlakeview.com/docs/llms.txt`. The live API wins over this file on any disagreement.
- `(await lakeview.capabilities.list()).actions` is what this token can do and which meters each operation counts against; `plan` on the same answer says whether the Plan has webinars and the Studio. Read it before driving an unfamiliar team.
