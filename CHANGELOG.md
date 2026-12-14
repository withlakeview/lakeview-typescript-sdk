# Changelog

All notable changes to this package are listed here. Releases follow [Semantic Versioning](https://semver.org).

## Unreleased

- BREAKING (`feat!`): the SDK is one generated method for each API operation plus a small hand-written core: connecting, sending with retries, one error type, paging, sending a file in parts and the webhook signature check. Every helper on top of that is gone; the lines below say what replaces each.
- BREAKING: one error type. `ApiError`, `TransportError`, `MissingFieldError`, `ListPagingError`, `StorageError`, `InvalidArgumentError` and the Operation and export error classes are gone; every error is a `LakeviewError`, told apart by `kind` (an API error code, `unknown`, `transport`, `missing_field`, `list_paging`, `storage` or `invalid_argument`).
- BREAKING: no trace ids. The `traceId` request option and `error.traceId` are gone, and the SDK sends no `X-Trace-Id` header.
- BREAKING: an error no longer has `cost`. What the server sent with a quota or budget denial is in `error.body`.
- BREAKING: `operations.wait()`, `operations.track()` and `OperationHandle` are gone. Read the Operation with `operations.get()` until its `status` is no longer `queued` or `running`, waiting `pollAfterSeconds` between reads. A failed Operation is no longer thrown: check `status` and `error`.
- BREAKING: the export downloader is gone: `exports.video()`, `exports.library()`, `ExportDestination`, and `directory()` in `@withlakeview/sdk/node`. `exports.manifestForVideo()`, `exports.create()` and `exports.get()` give each file's `key` and `url`; download them with `fetch`.
- BREAKING: the `preview*` methods are gone. A call that costs money has a generated twin whose name ends in `DryRun` (`videos.reprocessDryRun()`, `uploads.createSessionDryRun()`, ...) that returns a `CostEstimate`. `uploads.preview(file)` becomes `uploads.createSessionDryRun({ fileName, fileSize, contentType })`.
- BREAKING: `videos.page()` is gone. `videos.list()` reads every page.
- BREAKING: the `include` parameter is gone from `videos.get()` and the other reads, until the API's spec describes it.
- BREAKING: `folders.topLevel()` and `folders.inside()` are gone: pass `parentId` to `folders.list()`. `tags` and `customFieldsMissing` of `videos.list()` are one comma-separated string, as the API takes them.
- BREAKING: answers follow version 0.6.0 of the API's spec, where every answer is one resource or a list of one type. `capabilities.list()` returns one `Capability` with `actions`, `plan` and `testAccount`; `search.query()` returns a `Search` with `moments`; a Live Event's stream key is in `ingest`, not `meta.ingest`; a dry run returns a `CostEstimate` (was `OperationCost`); an Export and an Import are an `ExportOperation` and an `ImportOperation`.
- BREAKING: `videos.requestCaptionTranslations()` returns a promise of an array of Caption Translations, as the API answers.
- The generated calls an upload is made of are public: `uploads.createSession()`, `uploads.resumeSession()`, `uploads.finalize()`, `audioTracks.createUpload()` and `audioTracks.finalizeUpload()`. `uploads.start()`, `uploads.resume()` and `audioTracks.upload()` still send the parts for you.
- A Video has `availableActions`: the actions it can take now, each named by the `id` of a capability. It is read from the Video's own `meta`, which the API always sends; an answer without it throws a `missing_field` error.
- A Folder from `folders.list()` or `folders.get()` has `videosCount`, the Videos directly in it. A Folder from a write or an include has none.
- Breaking: every id is a `string`, as the API now writes it. `teamId`, the `id` of `createdBy`, a transcript segment's `id`, and `folderId`, `parentId` and `fieldSchemaId` in an answer were `number`.
- Breaking: an id is passed as a `string`. `folderId`, `parentId` and `fieldSchemaId` in a request, a Folder's id in a path and an upload's `folderId` no longer take a `number`, and a string of digits is sent as the text it is.
- An empty map is no longer read from `[]`: the API writes `{}`.
- Fixed: `search.query` is typed for an answer that has results. `data` is the list of Search Moments, `count` is a number and `indexStatus` is `"available"`; before, the type described only the answer of an empty index (`data: string[]`, `count: 0`).

## [0.2.0] - 2026-12-13

- `liveEvents`: create, read, list, edit, reschedule and cancel Live Events (webinars); add, read, list and remove their registrations; make and revoke a Studio guest link. `create` returns the event; an `encoder` event also carries its server address and stream key in `meta.ingest`, in that answer only.
- The `live_event.*` and `registration.created` webhook events are in `WebhookSubscription`.

## [0.1.0] - 2026-12-12

First release.

- Every operation of version 1 of the Lakeview API, with typed parameters and results generated from its OpenAPI spec.
- Uploads in parts with pause and resume, waiting on Operations, library and video exports, lists as async iterators, one error kind per API error code, and a webhook signature check.
- Runs on Node 22 and newer, Bun, Deno and Cloudflare Workers, with no runtime dependencies. File access is in `@withlakeview/sdk/node`.
