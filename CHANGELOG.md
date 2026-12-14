# Changelog

All notable changes to this package are listed here. Releases follow [Semantic Versioning](https://semver.org).

## Unreleased

- Breaking: `capabilities.list()` returns a promise of `{ data, meta }` in place of a list to iterate. `data` holds the capabilities; `meta.plan` says whether the Plan has webinars and the Studio, and `meta.testAccount` is there for a test account's key, with when the account is deleted and the link that keeps it.
- Fixed: `search.query` is typed for an answer that has results. `data` is the list of Search Moments, `count` is a number and `indexStatus` is `"available"`; before, the type described only the answer of an empty index (`data: string[]`, `count: 0`).

## [0.2.0] - 2026-12-13

- `liveEvents`: create, read, list, edit, reschedule and cancel Live Events (webinars); add, read, list and remove their registrations; make and revoke a Studio guest link. `create` returns the event; an `encoder` event also carries its server address and stream key in `meta.ingest`, in that answer only.
- The `live_event.*` and `registration.created` webhook events are in `WebhookSubscription`.

## [0.1.0] - 2026-12-12

First release.

- Every operation of version 1 of the Lakeview API, with typed parameters and results generated from its OpenAPI spec.
- Uploads in parts with pause and resume, waiting on Operations, library and video exports, lists as async iterators, one error kind per API error code, and a webhook signature check.
- Runs on Node 22 and newer, Bun, Deno and Cloudflare Workers, with no runtime dependencies. File access is in `@withlakeview/sdk/node`.
