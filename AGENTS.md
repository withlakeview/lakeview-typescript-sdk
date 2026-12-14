# @withlakeview/sdk

TypeScript SDK for Lakeview's `/api/v1`. It has no runtime dependencies: built-in `fetch` and Web Crypto only, so it runs on Node 22+, Bun, Deno and Workers. File access lives in `src/node.ts`, the `@withlakeview/sdk/node` entry point, and nowhere else.

## Layout

- `openapi/v1.json`, `names.json`, `api.json`, `conformance/`, `scripts/signoff-after-push.sh`, `scripts/within.sh`: copies from the SDKs' shared hub. Never edit them here. A case or a name that looks wrong is reported to the hub; the copy is refreshed from the hub with its `sync.sh`.
- `scripts/generate.mjs` writes `src/generated/` (model types, wire shapes, one method per operation) from `api.json`, which is the hub's reading of the spec and `names.json`. The generator only prints TypeScript: a question about what the spec means is answered in the hub. It takes the version the SDK names itself with from `package.json`. Never edit `src/generated/` by hand; change the generator and run `npm run generate`.
- Hand-written: `src/http.ts` (retries, idempotency keys, trace ids, storage requests), `src/base.ts` (reading answers, paging), `src/errors.ts`, `src/operations.ts` (waiting), `src/uploads.ts`, `src/exports.ts`, `src/webhooks.ts`, `src/resources.ts` (the methods `names.json` lists under `also`).
- `test/support/conformance.ts` is the runner for the hub's cases. `test/conformance.test.ts` runs them on Node; `scripts/runtimes.sh` runs every test on Node 22, the oldest Node supported, and the cases on Bun, Deno and the Workers runtime.

## Checks

- `npm run q` runs everything that needs only Node: `generate --check`, `tsc`, the tests (conformance cases and README snippets included), the comment check, and `scripts/check-package.sh` (pack, npm's dry run, install into a scratch project).
- `npm install` installs the lefthook hooks: a conventional subject on commit, and before a push `scripts/q.sh`, then `scripts/runtimes.sh`, then `scripts/signoff-after-push.sh`, which posts the signoff/tests and signoff/lint statuses once the pushed commit lands. No GitHub Actions run.
- `scripts/release.sh -n` is the release's dry run. A release needs a dated heading in `CHANGELOG.md`: `## [0.1.0] - 2026-12-12`.

## Rules

- Coding standards: `.ai/rules/app.md` (`src/**`), `.ai/rules/tests.md` (`test/**`), `.ai/rules/comments.md` (`src/**`, `test/**`, `scripts/**`), `.ai/rules/domain-language.md` (`src/**`, `test/**`).
- Source is written in TypeScript that Node can run by stripping the types: no enums, no parameter properties, no namespaces, and relative imports end in `.ts`.
- Every exported name is used by outside callers. A change that breaks a caller is `feat!` and raises the minor version while the version is 0.x.
- The API token never appears in an error, a log or anything printed from the client. A presigned URL's query string never does either, and a storage request never carries the token or follows a redirect.
- A new dependency needs a reason in the pull request. A runtime dependency needs the owner's word.
- Nobody publishes, tags or changes the repo's visibility except through `scripts/release.sh`, run by a maintainer.
- Never cite a document by section number. Say the rule in plain words, or quote it.
