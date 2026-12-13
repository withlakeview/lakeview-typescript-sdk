# Lakeview TypeScript SDK

The TypeScript client for the [Lakeview](https://withlakeview.com) video API. Upload videos, manage your library, run live streams, download exports and receive webhooks, with every call and answer typed.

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
const upload = await lakeview.uploads.start(await openFile('intro.mp4'));
if (!upload.video) throw new Error('The upload was paused.');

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

A list asks for more pages as you loop over it. `toArray()` returns every item at once.

```ts
for await (const video of lakeview.videos.list()) {
  console.log(video.id, video.title, video.status);
}
```

### Show upload progress

`onProgress` is called after each part. Return `false` from it to pause the upload, and continue later with `uploads.resume()`.

```ts
import { openFile } from '@withlakeview/sdk/node';

const upload = await lakeview.uploads.start(await openFile('intro.mp4'), {
  onProgress: ({ bytesUploaded, totalBytes }) => {
    console.log(`${bytesUploaded} of ${totalBytes} bytes`);
  },
});
```

In a browser or a Worker, pass a `File` in place of `openFile()`.

### Handle an error

Every error the SDK throws extends `LakeviewError` and has a `kind`. An error answer from the API is an `ApiError`: its `kind` is the API's error code, and `errors` names each field a failed validation refused.

```ts
import { ApiError } from '@withlakeview/sdk';

try {
  const video = await lakeview.videos.get(videoId);
  console.log(video.title);
} catch (error) {
  if (error instanceof ApiError && error.kind === 'resource_not_found') {
    console.log('No such video.');
  } else {
    throw error;
  }
}
```

Every error class and what it carries is in [errors.ts](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/src/errors.ts).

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
console.log(event.meta?.ingest.serverUrl, event.meta?.ingest.streamKey);

// Each person gets their own join link, shown only in the answer that adds them.
// Lakeview emails it to them unless you pass notify: false.
const registration = await lakeview.liveEvents.createRegistration(event.id, { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' });
console.log(registration.joinUrl);

// After the event, each registration says who attended and for how long.
for await (const person of lakeview.liveEvents.registrations(event.id)) {
  console.log(person.email, person.attended, person.minutesWatched);
}
```

`update()`, `reschedule()` and `cancel()` change a scheduled event. A `studio` event takes guest speakers backstage through `createGuestLink()`, and `revokeGuestLink()` turns the link off. The `live_event.*` and `registration.created` webhooks tell you when an event is scheduled, starts, ends, is cancelled or has its replay ready, and when someone signs up.

### Download an export

`exports.video()` downloads a video's source file into a folder, and with `tiers` its encoded renditions too. `exports.library()` does the same for every video you have.

```ts
import { directory } from '@withlakeview/sdk/node';

const exported = await lakeview.exports.video(videoId, directory('backup'), { tiers: ['renditions'] });
console.log(exported.downloadedKeys.length, 'files');
```

### Receive a webhook

Lakeview signs each webhook over its raw body, in a `Signature` header. `verifiedWebhookBody()` reads a standard `Request` and returns the body only when the signature is valid.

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

A delivery sent twice passes both times, so ignore an event you have already handled. When your framework hands you the raw body another way, call `verifyWebhookSignature(body, signature, secret)`.

### Everything else

Folders, search, screenings, imports, stats, captions and waiting on an operation work the same way. Each is a property of the client, and your editor shows every method with its documentation.

## Good to know

### Retries

A request is tried up to 3 times when the API says the error can be retried, or when no answer arrives. Every write carries one idempotency key across its tries, so a retry never applies a change twice. Only the last failure is thrown.

### Trace ids

Every API request carries an `X-Trace-Id` header. A failed call has the id in `error.traceId` and in its message: quote it when you write to support. To follow a call through your own logs, pass your own id, which must be a ULID: the SDK refuses anything else, because Lakeview would replace it with an id of its own.

```ts
await lakeview.videos.get(videoId, undefined, { traceId: '01JQ8Z5K3V9X2M4N6P8R0T1W3Y' });
```

### Optional and null fields

In an answer, a field the API has no value for is `null`. In a request, leave a field out to keep it as it is, and pass `null` to clear it.

```ts
await lakeview.screenings.update(screeningId, { title: 'Launch day', label: null });
```

### Client options

| Option | Purpose |
|---|---|
| `token` | Your API token. Without it the API answers 401. |
| `baseUrl` | The API address, version included. Defaults to `https://withlakeview.com/api/v1`. |
| `fetch` | Used in place of the runtime's own `fetch`, for a proxy or a test. |
| `timeoutMs` | How long one try of an API request may take. Defaults to 8000. |
| `sleep` | Used in place of a real wait between tries and polls, for a test. |

Each call also takes its own options as the last argument: `signal` to stop it, `traceId`, and `idempotencyKey` to repeat a write safely from another process.

### Testing your app

Pass your own `fetch` to answer the SDK's requests in a test. No network is used.

```ts
import { Lakeview } from '@withlakeview/sdk';

const lakeview = new Lakeview({
  token: 'test',
  fetch: async () => Response.json({ data: [], meta: { last_page: 1, total: 0 } }),
});
console.log(await lakeview.videos.list().toArray()); // []
```

## For coding agents

Install the SDK's agent skill into your project with `npx skills add withlakeview/lakeview-typescript-sdk`.

## Documentation

- API reference: [withlakeview.com/docs/api](https://withlakeview.com/docs/api)
- All docs: [withlakeview.com/docs](https://withlakeview.com/docs)

## Versioning and support

Releases follow [Semantic Versioning](https://semver.org) and are listed in the [changelog](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/CHANGELOG.md). While the version is 0.x, a breaking change raises the minor version, so `^0.1.0` takes fixes and new features only.

Report a bug or ask a question in [GitHub issues](https://github.com/withlakeview/lakeview-typescript-sdk/issues). For your Lakeview account, write to support@withlakeview.com.

## Development

```sh
npm install
npm run q    # types, tests, the snippets in this file, and the package
```

## Licence

MIT. See [LICENSE](https://github.com/withlakeview/lakeview-typescript-sdk/blob/main/LICENSE).
