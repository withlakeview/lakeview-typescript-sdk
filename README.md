# Lakeview TypeScript SDK

The Lakeview TypeScript SDK is a typed client for the [Lakeview](https://withlakeview.com) API. It covers every operation in the API: videos, uploads, operations, live streams, screenings, exports, webhooks and the rest. You pass a file or an id and get back typed objects. It sends your API token, adds an idempotency key to every write, retries what is safe to retry, and turns each API error into an error you can tell apart by its `kind`.

It has no runtime dependencies. It uses the built-in `fetch` and Web Crypto, so it runs on Node, Bun, Deno and Cloudflare Workers.

## Requirements

- Node 22 or newer, Bun, Deno, or Cloudflare Workers
- TypeScript 5 or newer, if you use the types
- A Lakeview API token, made in the Lakeview dashboard, with the abilities your calls need

## Install

The SDK is on [npm](https://www.npmjs.com/package/@withlakeview/sdk) as `@withlakeview/sdk`. It is an ES module.

```sh
npm install @withlakeview/sdk
```

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });
```

| Option | Purpose |
|---|---|
| `token` | Your API token, sent as a bearer token. Without it the API answers 401. |
| `baseUrl` | The API address, version included. Defaults to `https://withlakeview.com/api/v1`. |
| `fetch` | Used in place of the runtime's own `fetch`, for a proxy or a test. |
| `timeoutMs` | How long one try of an API request may take. Defaults to 8000. |

No account yet? `testAccounts.create()` needs no token and returns a key for a 12-hour test account. Its Videos carry a TEST mark and play only in embeds on localhost. Open the claim link it returns to keep the account as a Free Team; otherwise it is deleted with its Videos after 12 hours.

```ts
import { Lakeview } from '@withlakeview/sdk';

const account = await new Lakeview().testAccounts.create();
const lakeview = new Lakeview({ token: account.token });
console.log(account.claimUrl, account.expiresAt);
```

## Quick start

```ts
import { Lakeview } from '@withlakeview/sdk';
import { openFile } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });

// Upload a file. The SDK splits it into parts and finishes the upload.
const result = await lakeview.uploads.start(await openFile('./intro.mp4'));
const uploaded = result.video; // null only when you paused the upload

// Read it back, with its renditions and assets.
const video = await lakeview.videos.get(uploaded!.id, { include: ['renditions', 'assets'] });
console.log(video.title, video.status, video.renditions?.length);

// List every video. The list reads every page as you iterate.
for await (const each of lakeview.videos.list()) {
  console.log(each.id, each.title);
}
```

Each answer is a plain object with its `id` and the resource's attributes in camelCase, such as `video.createdAt`. The types (`Video`, `LiveStream`, `Operation`, ...) are generated from the API's OpenAPI spec.

## Guide

Each part of the API is a property of the client: `videos`, `uploads`, `imports`, `operations`, `folders`, `search`, `liveStreams`, `screenings`, `exports`, `webhookEndpoints`, `stats`, `team`, `apiTokens`, `assets`, `audioTracks`, `renditions`, `fieldSchemas`, `capabilities` and `testAccounts`.

A method takes the ids in its path first, then one object with the body fields and filters, then the options of the call:

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });

const folder = await lakeview.folders.create({ name: 'Webinars' });
await lakeview.videos.moveToFolder('vid_123', { folderId: Number(folder.id) });
const inFolder = await lakeview.videos.list({ folderId: folder.id, tags: ['onboarding'] }).toArray();
console.log(inFolder.length);
```

### Lists

A method that returns many items returns a `List`. Loop over it with `for await`, or call `toArray()`. Nothing is requested until you do. A list the API pages by cursor (the stats rows) hands out each page as it arrives. A list it pages by number is read whole first: when it gets shorter while it is read, the SDK reads it again so no item is skipped.

### Uploads

`uploads.start()` takes anything with a `name`, a `size` and a `slice()`: a `File` from a form or `Bun.file()` works as it is, and `openFile(path)` from `@withlakeview/sdk/node` reads a file on disk one part at a time. Parts go up one after another.

```ts
import { Lakeview } from '@withlakeview/sdk';
import { openFile } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });
const file = await openFile('./talk.mov');

const paused = await lakeview.uploads.start(file, {
  folderId: 12,
  sourceMetadata: { durationSeconds: 1840 },
  // Keep the session's id: after a failure, uploads.resume() continues from it.
  onSession: (session) => console.log(session.id),
  // Called after each part. Return false to pause.
  onProgress: ({ bytesUploaded, totalBytes }) => bytesUploaded / totalBytes < 0.5,
});

if (!paused.complete) {
  const finished = await lakeview.uploads.resume(paused.session.id, file);
  console.log(finished.video?.id);
}

// What the upload would cost, without uploading anything.
const cost = await lakeview.uploads.preview(file);
console.log(cost.verdict);
```

### Operations

Slow changes, such as reprocessing a video, return an `Operation`. `operations.wait()` polls it at the pace the server asks for and returns once it has succeeded:

```ts
import { Lakeview, OperationFailedError, OperationTimedOutError } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });

const operation = await lakeview.videos.reprocess('vid_123');
try {
  const done = await lakeview.operations.wait(operation.id, { maxPolls: 300 });
  console.log(done.status);
} catch (error) {
  if (error instanceof OperationFailedError) console.error(error.status, error.errorReason);
  else if (error instanceof OperationTimedOutError) console.error('still', error.lastStatus);
  else throw error;
}
```

It throws `OperationFailedError` when the operation ends `failed` or `cancelled`, and `OperationTimedOutError` when it is still running after its last poll. `operations.track(operation)` gives a handle with `refresh()` and `wait()` when you want to poll yourself.

### Live streams

`liveStreams.reserve({ title: 'Town hall' })` returns a Live Stream with `ingestServerUrl` and `ingestStreamKey` for your encoder. Only this answer carries them, so store them. `goLive()`, `end()` and `playback()` take the stream's id.

### Exports

`exports.library(destination)` asks Lakeview for an export of the whole library, waits for it, and downloads every file. `exports.video(videoId, destination)` does the same for one video. Pass `tiers: ['renditions']` to include the encoded renditions. `directory(path)` from `@withlakeview/sdk/node` is a destination that writes into a folder; write your own `ExportDestination` to store the files elsewhere, such as in a bucket from a Worker. A download has no limit on its total time; it fails, and is tried again, when no byte arrives for 60 seconds.

```ts
import { Lakeview } from '@withlakeview/sdk';
import { directory } from '@withlakeview/sdk/node';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });

const outcome = await lakeview.exports.video('vid_123', directory('./backup'), {
  tiers: ['renditions'],
  onProgress: ({ objectsCompleted, totalObjects }) => console.log(`${objectsCompleted}/${totalObjects}`),
});
console.log(outcome.downloadedKeys);
```

### Webhooks

Lakeview signs each webhook with HMAC-SHA256 over the raw body, in a `Signature` header. `verifiedWebhookBody()` reads a standard `Request` and returns its body only when the signature is valid:

```ts
import { verifiedWebhookBody } from '@withlakeview/sdk';

export default {
  async fetch(request: Request, env: { LAKEVIEW_WEBHOOK_SECRET: string }): Promise<Response> {
    const body = await verifiedWebhookBody(request, env.LAKEVIEW_WEBHOOK_SECRET);
    if (body === null) return new Response('Forbidden', { status: 403 });

    const delivery = JSON.parse(body) as { event: string };
    console.log(delivery.event);
    return new Response(null, { status: 204 });
  },
};
```

With a framework that gives you the raw body another way, call `verifyWebhookSignature(rawBody, signatureHeader, secret)`; it answers `true` or `false`. Check the body exactly as received, before any JSON parsing.

The signature covers only the body, so a delivery sent twice passes both times: make your handler ignore an event it has already handled. To rotate the secret without refusing deliveries already queued under the old one, pass `['new', 'old']` as the secret, and remove the old one once those deliveries stop.

### Testing your app

Pass your own `fetch` to answer the SDK's requests in a test. No network is used:

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({
  token: 'test',
  fetch: async () => Response.json({ data: [], meta: { last_page: 1, total: 0 } }),
});
console.log(await lakeview.videos.list().toArray()); // []
```

## Errors and retries

Every error the SDK raises extends `LakeviewError` and has a `kind`. An error answer from the API is an `ApiError`: its `kind` is the server's error code (`rate_limited`, `validation_failed`, `feature_not_on_plan`, ...), or `unknown` for a code this version does not know. It also carries `code`, `status`, `category`, `title`, `detail`, `remediation`, `retryable`, `retryAfterSeconds`, `docsUrl`, `cost` and `traceId`.

```ts
import { ApiError, Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });

try {
  await lakeview.videos.get('vid_123', undefined, { traceId: '01JG5Z3V8Q4T6W9Y2B4D6F8H0K' });
} catch (error) {
  if (error instanceof ApiError && error.kind === 'resource_not_found') {
    console.error(error.detail, error.traceId);
  } else {
    throw error;
  }
}
```

The other errors are not about an API answer: `TransportError` (no answer arrived on any try), `MissingFieldError`, `ListPagingError`, `OperationFailedError`, `OperationTimedOutError`, `UnexpectedOperationStatusError`, `StorageError`, `UnsafeExportKeyError`, `ExportManifestMissingError`, `ExportObjectMissingError` and `InvalidArgumentError`.

The SDK retries an error the server marks as retryable (a 429 or a 5xx when the server says nothing), up to 3 tries in all, waiting as long as the server asks, at most 300 seconds. Only the last failure is thrown. A request that never gets an answer (Lakeview unreachable, a timeout) is tried 3 times too, and then throws `TransportError`. Every write sends one idempotency key for all its tries, so a retry never applies a change twice. Pass `idempotencyKey` in a call's options to repeat a write safely from another process.

Every API request carries an `X-Trace-Id` header, which names the request in Lakeview's logs. Pass `traceId` in a call's options to use your own id, so one action can be followed across your logs and Lakeview's; Lakeview uses it when it is a ULID. Without one the SDK makes a fresh ULID for each call, and every request and retry of that call carries it. Read it from `error.traceId` on an `ApiError` or a `TransportError`. The error's message names it too, so you can quote it to support.

`MissingFieldError` means a successful answer left out a field the API always sends. The request may still have succeeded on the server, so read the resource again before you repeat a write. `ListPagingError` means a list could not be read whole; when its `retryable` is true the list kept changing, so ask for it again.

Pass `signal` in a call's options to stop it: no further try, poll, part or download is started once the signal is aborted.

## Versioning and support

Releases follow [Semantic Versioning](https://semver.org) and are listed in [CHANGELOG.md](CHANGELOG.md). While the version is 0.x, a breaking change raises the minor version (0.1 to 0.2), so `^0.1.0` takes fixes and new features without breaking changes. The SDK speaks version 1 of the Lakeview API.

Report a bug or ask a question in [GitHub issues](https://github.com/withlakeview/lakeview-typescript-sdk/issues). For your Lakeview account, write to support@withlakeview.com.

## Documentation

- API reference: [withlakeview.com/docs/api](https://withlakeview.com/docs/api)
- All docs: [withlakeview.com/docs](https://withlakeview.com/docs)

## Development

```sh
npm install
npm run q          # generated code is current, types, tests, the README's snippets, the package
```

`npm install` also installs the maintainers' git hooks. Their pre-push check runs `npm run q` and then the conformance cases on Bun, Deno and the Workers runtime, which outside contributors may not have: run `npm run q` yourself, and push with `LEFTHOOK=0` set.

`openapi/v1.json`, `names.json` and `conformance/` are copies from the SDKs' shared hub and are never edited here. `npm run generate` writes `src/generated/` from them.

## Licence

MIT. See [LICENSE](LICENSE).
