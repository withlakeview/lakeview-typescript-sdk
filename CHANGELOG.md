# Changelog

All notable changes to this package are listed here. Releases follow [Semantic Versioning](https://semver.org).

## [0.8.0] - 2026-12-30

0.8.0 needs a Lakeview that sends a Video's `search_listing` and `search_markup`, and `skipped` in an Export Manifest (see 0.7.0). Against a Lakeview without them, calls that return a Video or an Export Manifest fail with `missing_field`, and a write may still have taken effect. If you use any of the calls below, stay on 0.6.0 until Lakeview sends all three fields.

- `exports.manifestForVideo()` or `exports.get()` for a finished Export.
- `videos.get()`, `videos.list()` with a nonempty page, `videos.create()`, `videos.update()`, `videos.archive()`, `videos.moveToFolder()`, `videos.retranscribe()` or `videos.transcribeAnyway()`.
- `uploads.start()`, `uploads.resume()` or `uploads.finalize()`.
- `folders.get()` when you include Videos, or `operations.get()`, `operations.cancel()`, `videos.replaceSource()`, `videos.reprocess()` or `videos.retryFailed()` when you include a Video as the Operation's subject.

The SDK is cut back to the calls of the API, the upload in parts and the webhook checks. Seven things your code may use are changed or gone; each line that starts with "Breaking" says what to write instead.

- Breaking: `uploads.start()` takes the content type as its second argument: `uploads.start(file, 'video/mp4', options)`. The SDK no longer reads it from the file ending, and the `contentType` option and the `StartUploadOptions` type are gone. Lakeview says which types it takes; the argument's type lists them.
- Breaking: `audioTracks.upload()` takes the content type as its third argument: `audioTracks.upload(videoId, file, 'audio/mpeg', durationSeconds)`. A file ending the SDK did not know is no longer refused before anything is sent.
- Breaking: an upload cannot be paused. What `onProgress` returns is ignored, and `UploadResult` is `{ session, video }`: `complete` is gone and `video` is never `null`. Stop an upload with `signal`.
- Breaking: the `onSession` option is gone. To get the id before sending the file, make the Upload Session with `uploads.createSession({ fileName, fileSize, contentType })`, keep its id, and send the file with `uploads.resume(id, file)`. Call `resume()` again with the same id while the session is `uploading`.
- Breaking: `List.toArray()` is gone. Loop over a list with `for await`, or call `Array.fromAsync(list)`.
- Breaking: `verifiedWebhookBody()` is gone. Read the body yourself and call `verifyWebhook(body, { signature, timestampedSignature }, secret)` with the values of the `Signature` and `Lakeview-Signature` headers.
- Breaking: `DEFAULT_BASE_URL` is no longer exported. A client without `baseUrl` still uses `https://withlakeview.com/api/v1`.
- An error's `category` is the `meta.category` of the answer, which the API sends with every error. For an error answer without it, `category` is now `null`; the SDK no longer fills in a category of its own for the code.
- The error codes in `ApiErrorCode` are written from the API spec when the SDK is built, so a code the API adds becomes a kind of its own with the next release.
- A Video has `searchListing`, the switch that lets search engines list it, and `searchMarkup`, the schema.org `VideoObject` and the key moments a page that embeds the Video prints, or `null` while the Video is not listed. `videos.update()` takes `searchListing`; only the owner or an admin may send it. `searchMarkup.videoObject` keeps the API's schema.org keys, so `JSON.stringify()` of it is the JSON-LD to print.
- Writes and calls to `exports.manifestForVideo()` and `exports.get()` have 30 seconds per try by default. Other GETs still have 8 seconds and requests carrying a file still have 300 seconds.
- If `uploads.start()` throws a `LakeviewError` after creating the Upload Session, check its status with `uploads.get(error.uploadSessionId)`. The Video may already exist.

## [0.7.0] - 2026-12-30

The videos an Export skipped, and the error kind for the Overage limit. Exports need a Lakeview that sends `skipped`, which was not yet live when 0.7.0 came out: against an older Lakeview, `exports.manifestForVideo()`, and `exports.get()` of a finished Export, fail with `missing_field` for `skipped`. Stay on 0.6.0 for exports until Lakeview sends it. Nothing else needs a change in your code.

- An Export Manifest has `skipped`: each video whose requested files were refused on this read, with its `videoId`, `title` and `reason` (`video_archived`, `no_edition` or `video_deleted`), each with a doc comment.
- An error answer can have the kind `overage_limit_reached` (402, category `quota`): the action would pass the most Overage the plan allows in a billing period. Lakeview support can raise that limit, or it resets with the next period.

## [0.6.0] - 2026-12-29

A webhook delivery without `Lakeview-Signature` is now refused by default. See the line that starts with "Breaking".

- Breaking: `verifyWebhook()` and `verifiedWebhookBody()` now refuse deliveries without `Lakeview-Signature` by default. If a proxy drops `Lakeview-Signature` or your test fixtures include only `Signature`, pass `{ requireTimestamp: false }` until you fix the proxy or fixtures. This option will be removed in a later release.

## [0.5.0] - 2026-12-28

A registrant's link again, deleting a viewer, an Operation's subject, and more time for a call that finishes an upload. Nothing needs a change in your code.

- `liveEvents.sendRegistrationLink()` emails a registrant their join link again. `viewers.delete()` removes one person from the record of who watched.
- An Operation has `subject`, the Video the work is for, when the call asks for it with `include`.
- A Live Event has `registrationLimit`. Booking a meeting takes `participantsTold`: you confirm that the people in the call know that it is recorded and shown live.
- A call that finalizes an upload or replaces a Video's Source now has 30 seconds for its answer instead of 8. Lakeview can take 25 seconds to finalize a large file, and the SDK could report a failure although the Video was made. A `timeoutMs` you set still holds for every request.
- A Watch Link and a Folder Share Link can allow downloads: `allowsDownload: true` on `videos.createWatchLink()` or `folders.createShareLink()` lets anyone who has the link also save the source file, with no login. It is off by default and needs a paid plan, and a Watch Link with a viewer watermark cannot have it. Created and listed links have `allowsDownload`.
- `videos.updateWatchLink()` and `folders.updateShareLink()` turn `allowsDownload` on or off for a link that was already sent. The link's address stays the same. After it is turned off, a download address that someone already got works for up to 24 hours.

## [0.4.0] - 2026-12-26

Event Files, a planned length for events, preparing a live stream early, and a webhook check that refuses an old delivery. One error code is gone; see the line that starts with "Breaking".

- `verifiedWebhookBody()` and the new `verifyWebhook()` check the `Lakeview-Signature` header, which carries the time of sending and a signature over that time and the body. A delivery that has it passes only on that signature, and only while its time is within 5 minutes of the clock (`toleranceSeconds`), so a captured delivery cannot be sent again later. A delivery without it passes on `Signature` alone, as before, unless `requireTimestamp` is set. `verifyWebhookSignature()` is unchanged: it checks `Signature` alone and gives no protection against a replay.
- `liveStreams.prepare(id)` asks Lakeview to prepare a scheduled stream for its encoder now instead of 30 minutes before its start, so the encoder can connect early. It returns the Live Stream.
- A Live Stream has `preparation`: `state` (`not_prepared`, `preparing`, `ready` or `unable`), `reason` and `prepares_at`, as the API sends them, or `null` once the stream has a feed or ended, and for a stream on a server that needs no preparing.
- The error code `upload_size_unverified` is a kind of its own, in the `server` category: storage could not report the size of an uploaded file, so the Upload Session failed; start a new upload.
- The SDK follows the current API spec: creating a meeting bridge and scheduling or rescheduling a live event take `expectedViewers`, the expected concurrent viewers; a Live Stream and its credentials have `ingestServerUrl`, the encoder's server address, and their bridge has `recordingSource`; an Operation's error has `message`.
- A restream destination has `delivery` (`applied`, `pending` or `refused`): whether Lakeview's current settings for it reached the live server, and `deliveryRefusal` (`stale`, `too_many_destinations` or `null`), the reason for a refusal.
- `WebhookEvent` has `operation.succeeded` and `operation.failed`, which Lakeview already delivers. Code that handles every `WebhookEvent` value with no default branch needs the two new ones.
- Event Files, the PDFs an event shares with its viewers: `liveEvents.files()`, `addFile()`, `shareFile()`, `replaceFile()` and `deleteFile()`. The error codes `live_event_not_live`, `event_file_wrong_type`, `event_file_too_large`, `event_file_limit_reached`, `event_file_infected` and `event_file_check_unavailable` are kinds of their own.
- A request that carries a file, such as captions, now has 300 seconds for its answer instead of 8. A `timeoutMs` you set still holds for every request.
- A Live Event has `embedOnly`, and a registration has `externalId`.
- Creating and rescheduling a Live Event take `plannedMinutes`, how long you plan it to last, and a Live Event has it. It sets the end of the entry in registrants' calendars.
- `WebhookEvent` has `registration.cancelled`. Code that handles every `WebhookEvent` value with no default branch needs it.
- `liveEvents.deleteRegistration()`: removing a registration works however the person registered. Before the event starts, Lakeview now emails them that it is cancelled, unless they were added with `notify: false`.
- Breaking: `live_disabled` is no longer an `ApiErrorCode`. The API no longer returns that code; an error that still carried it would have the kind `unknown`.

## [0.3.0] - 2026-12-16

The SDK follows version 0.7.0 of the API's spec and is cut down to one generated method for each API operation plus a small hand-written core: connecting, sending with retries, one error type, paging, sending a file in parts and the webhook signature check. Most code written against 0.2.0 needs a change. Each line under "Breaking" says what to change.

### Breaking

Errors

- One error type. `ApiError`, `TransportError`, `MissingFieldError`, `ListPagingError`, `StorageError`, `InvalidArgumentError`, `OperationFailedError`, `OperationTimedOutError`, `UnexpectedOperationStatusError` and the export error classes are gone. Catch `LakeviewError` and tell errors apart by `kind`: an API error code, or `unknown`, `transport`, `missing_field`, `list_paging`, `storage` or `invalid_argument`. The type `ApiErrorKind` is now `ErrorKind`.
- An error no longer has `cost`. What the server sent with a quota or budget denial is in `error.body`.
- No trace ids. The `traceId` request option and `error.traceId` are gone, and the SDK sends no `X-Trace-Id` header. Remove the option from your calls.

Helpers that are gone

- `operations.wait()`, `operations.track()`, `OperationHandle`, `TrackedOperation` and `WaitOptions` are gone. Read the Operation with `operations.get()` until its `status` is no longer `queued` or `running`, waiting `pollAfterSeconds` between reads. A failed Operation is no longer thrown: check `status` and `error`.
- The export downloader is gone: `exports.video()`, `exports.library()`, `ExportDestination`, `ExportOptions`, `ExportOutcome`, `ExportProgress`, `assertSafeExportKey` and `directory()` in `@withlakeview/sdk/node`. `exports.manifestForVideo()`, `exports.create()` and `exports.get()` give each file's `key` and `url`; download them with `fetch`.
- The `preview*` methods are gone. A call that costs money has a generated twin whose name ends in `DryRun` (`videos.reprocessDryRun()`, `videos.retryFailedDryRun()`, `videos.retranscribeDryRun()`, `videos.transcribeAnywayDryRun()`, `videos.requestCaptionTranslationsDryRun()`, `uploads.createSessionDryRun()`). It returns a `CostEstimate`, which was `OperationCost`. `uploads.preview(file)` becomes `uploads.createSessionDryRun({ fileName, fileSize, contentType })`.
- `videos.page()` and `VideoPage` are gone. `videos.list()` reads every page; narrow a long list with its filters.
- `folders.topLevel()` and `folders.inside(id)` are gone. Call `folders.list({ parentId: null })` and `folders.list({ parentId: id })`.
- `screenings.revokeHlsLink(id)` is gone. Call `videos.revokeWatchLink(id)`: the API revokes both kinds of link there.
- `assets.attach()` and `assets.update()` take a `FormData` you build, with the fields the API names, in place of a language and a `CaptionFile`. The `CaptionFile` type is gone.

Arguments

- Every id is passed as a `string`. `folderId`, `parentId` and `fieldSchemaId` in a request, a Folder's id in a path and an upload's `folderId` no longer take a `number`.
- These calls take their parameters before the request options, because they now take `include`: `videos.archive()`, `videos.reprocess()`, `videos.retryFailed()`, `videos.transcribeAnyway()`, `operations.get()` and `operations.cancel()`. Where you passed options as the second argument, pass them as the third: `videos.reprocess(id, undefined, { signal })`. Options left in the old place throw an `invalid_argument` error before anything is sent.
- `include`, the `origin` filter of `videos.list()` and `tiers` of `exports.manifestForVideo()` are typed as lists of the words the API takes, where they were `string[]`. A word the API does not take no longer compiles.

Answers

- Every id in an answer is a `string`, as the API writes it. `teamId`, the `id` of `createdBy`, a transcript segment's `id`, `folderId`, `parentId` and `fieldSchemaId` were `number`. Compare them as strings.
- An answer is one resource or a list of one type, with nothing beside it. What was in `meta` is on the resource:
  - `capabilities.list()` returns a promise of one `Capability` with `actions`, `plan` and `testAccount`. It was a list of capabilities, each with `ability`, `feature`, `costModel` and `operation`.
  - `search.query()` returns a `Search` with `moments`, `count` and `indexStatus`.
  - An Operation has `partial`, `cost` and `preservedCaptionCount` itself. The `meta` on the answers of `videos.reprocess()`, `videos.retryFailed()`, `videos.replaceSource()` and `operations.cancel()` is gone, with the types `OperationMeta` and `ReplaceSourceOperationMeta`.
  - An Export and an Import have `pollAfterSeconds` themselves, and an Export has its `manifest`. Their `meta` is gone.
  - A Live Event's stream key is in `ingest`, which is `null` on every answer but the one that creates an `encoder` event. It was in `meta.ingest`.
  - An Upload Session has `presignedUrls` and `completedParts` itself.
- `videos.requestCaptionTranslations()` returns a promise of an array of Caption Translations. It returned `{ data, meta }`.
- `createdBy` is a `Maker` or `null` on every resource that has one.
- An empty map is no longer read from `[]`: the API writes `{}`.

### Added

- `include` on every call that answers with a Video or a Folder, `uploads.finalize()` included. Pass a list, `videos.get(id, { include: ['renditions', 'folder'] })`, and read the related resources from the answer. On a write, `include` goes in the same object as the body's fields. The calls that answer with an Operation take `include: ['subject']` too, but the API's spec does not describe an Operation's `subject` yet, so the `Operation` type has no such property.
- A call without a body refuses a key that is none of its parameters with an `invalid_argument` error, where it was dropped.
- A list the API takes as one value with commas (`include`, `tags`, `customFieldsMissing`, `origin`, `tiers`) is passed as an array. An empty array sends nothing.
- A field that holds a credential is left out of what `console.log` and `util.inspect` print for an answer, on Node, Bun and Deno: an API token, a stream key, a signing secret, a join link, a signed playback address. `[hidden]` is printed in its place. The field itself is unchanged: read it and store it as before, and `JSON.stringify` still writes it. Which fields these are comes from the API's spec.
- A Video has `availableActions`: the actions it can take now, each named by the `id` of a capability.
- A Folder from `folders.list()` or `folders.get()` has `videosCount`, and a Folder from `folders.get()` has `subfoldersCount`. A Folder from a write or an include has neither.
- The generated calls an upload is made of are public: `uploads.createSession()`, `uploads.resumeSession()`, `uploads.finalize()`, `audioTracks.createUpload()` and `audioTracks.finalizeUpload()`. `uploads.start()`, `uploads.resume()` and `audioTracks.upload()` still send the parts for you.

### Fixed

- `search.query()` is typed for an answer that has results. Before, the type described only the answer of an empty index.

## [0.2.0] - 2026-12-13

- `liveEvents`: create, read, list, edit, reschedule and cancel Live Events (webinars); add, read, list and remove their registrations; make and revoke a Studio guest link. `create` returns the event; an `encoder` event also carries its server address and stream key in `meta.ingest`, in that answer only.
- The `live_event.*` and `registration.created` webhook events are in `WebhookSubscription`.

## [0.1.0] - 2026-12-12

First release.

- Every operation of version 1 of the Lakeview API, with typed parameters and results generated from its OpenAPI spec.
- Uploads in parts with pause and resume, waiting on Operations, library and video exports, lists as async iterators, one error kind per API error code, and a webhook signature check.
- Runs on Node 22 and newer, Bun, Deno and Cloudflare Workers, with no runtime dependencies. File access is in `@withlakeview/sdk/node`.
