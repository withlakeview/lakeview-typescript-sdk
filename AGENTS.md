# @withlakeview/sdk

TypeScript SDK for Lakeview's `/api/v1`. It has no runtime dependencies: built-in `fetch` and Web Crypto only, so it runs on Node 22+, Bun, Deno and Workers. File access lives in `src/node.ts`, the `@withlakeview/sdk/node` entry point, and nowhere else.

## Layout

- `openapi/v1.json`, `names.json`, `api.json`, `conformance/`, `scripts/signoff-after-push.sh`, `scripts/within.sh`, `scripts/check-hub.sh`: copies from the SDKs' shared hub. Before a push, `scripts/check-hub.sh` checks that they match the hub's main on GitHub. Never edit them here. A case or a name that looks wrong is reported to the hub; the copy is refreshed from the hub with its `sync.sh`.
- `scripts/generate.mjs` writes `src/generated/` (model types, wire shapes, the error codes, one method per operation) from `api.json`, which is the hub's reading of the spec and `names.json`. The generator only prints TypeScript: a question about what the spec means is answered in the hub. It takes the version the SDK names itself with from `package.json`. Never edit `src/generated/` by hand; change the generator and run `npm run generate`.
- Hand-written, and nothing else is: `src/client.ts` and `src/index.ts` (the client and what the package exports), `src/http.ts` (auth, retries, idempotency keys, storage requests), `src/base.ts` (sending an operation, paging), `src/wire.ts` (reading and writing the API's JSON by the generated shapes), `src/list.ts`, `src/errors.ts` (the one `LakeviewError`), `src/uploads.ts` (sending a file in parts through the generated calls), `src/node.ts` (`openFile`), `src/webhooks.ts`. No convenience helper is added on top of a generated call, and the generator has no table of special cases: a name or a shape that looks wrong is fixed in the API or in the hub. It stops when two things it prints would get one name. `conformance/README.md` has the rules every Lakeview SDK follows, under "One rule in every SDK".
- `test/support/conformance.ts` is the runner for the hub's cases. `test/conformance.test.ts` runs them on Node; `scripts/runtimes.sh` runs every test on Node 22, the oldest Node supported, and the cases on Bun, Deno and the Workers runtime.

## Checks

- `npm run q` runs everything that needs only Node: `generate --check`, `tsc`, the tests (conformance cases and README snippets included), the comment check, and `scripts/check-package.sh` (pack, npm's dry run, install into a scratch project).
- `npm install` installs the lefthook hooks: a conventional subject on commit. A push runs no checks.
- GitHub runs `scripts/q.sh`, then `scripts/runtimes.sh`, on each pull request that is ready for review (`.github/workflows/ci.yml`). `main` requires them to pass.
- `scripts/release.sh -n` is the release's dry run. A release needs a dated heading in `CHANGELOG.md`: `## [0.8.0] - 2026-12-30`.

## Rules

- Coding standards: `.ai/rules/app.md` (`src/**`), `.ai/rules/tests.md` (`test/**`), `.ai/rules/comments.md` (`src/**`, `test/**`, `scripts/**`), `.ai/rules/domain-language.md` (`src/**`, `test/**`).
- Source is written in TypeScript that Node can run by stripping the types: no enums, no parameter properties, no namespaces, and relative imports end in `.ts`.
- Every exported name is used by outside callers. A change that breaks a caller is `feat!` and raises the minor version while the version is 0.x.
- A field `api.json` marks `secret` holds a credential. `src/wire.ts` keeps it out of what `console.log` prints for an answer, from the flag the generator writes into the field's shape. Nothing decides this from a field's name.
- The API token never appears in an error, a log or anything printed from the client. A presigned URL's query string never does either, and a storage request never carries the token or follows a redirect.
- A new dependency needs a reason in the pull request. A runtime dependency needs the owner's word.
- Nobody publishes, tags or changes the repo's visibility except through `scripts/release.sh`, run by a maintainer.
- Never cite a document by section number. Say the rule in plain words, or quote it.
