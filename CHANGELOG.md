# Changelog

All notable changes to this package are listed here. Releases follow [Semantic Versioning](https://semver.org).

## [0.1.0] - 2026-12-12

First release.

- Every operation of version 1 of the Lakeview API, with typed parameters and results generated from its OpenAPI spec.
- Uploads in parts with pause and resume, waiting on Operations, library and video exports, lists as async iterators, one error kind per API error code, and a webhook signature check.
- Runs on Node 22 and newer, Bun, Deno and Cloudflare Workers, with no runtime dependencies. File access is in `@withlakeview/sdk/node`.
