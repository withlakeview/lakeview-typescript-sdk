---
paths:
    - 'src/**'
---

# Source

## One rule, one place

A wire rule, a mapping or a default is written once, and every other site calls it. The error codes are one generated list; a clamp is one constant; every API request goes through `Http.send` and every storage request through `Http.putPart`.

## Generated code stays generated

A model type, a wire shape or a plain operation method comes from `scripts/generate.mjs`. When the output is wrong, fix the generator or the hub's spec copy, never the file under `src/generated/`.

## Code earns its place

Every class, function and option has a reader and owns behaviour its caller couldn't write in a line. Inline a wrapper that only passes through and a helper that serves one call site.

## Nothing beside the core

The SDK is one generated method per operation, the upload in parts, the webhook checks, and what connects and reads a list. It exports no API address, has no helper that reads a framework's or a runtime's request object, no second way to read a list, and no table the spec already holds: no error category per code, no content type per file ending. `conformance/README.md` lists these rules for every Lakeview SDK under "One rule in every SDK".

## Delete what nothing reads

A constant, option, method or export that no caller reads is deleted, not kept for later.

## Read what the server sent

When the server sends a fact, the SDK reads that field instead of working it out again. A field the spec always sends is typed without `null`. If the server leaves it out, it reads as the type's empty value; the call does not fail.

## Runs everywhere

`src/` outside `src/node.ts` imports nothing from `node:` and uses only what Node 22, Bun, Deno and Workers all have: `fetch`, `crypto`, streams, `AbortSignal`.

## Handle the states that can happen

Checks, catches and fallbacks exist only for a state the server or the caller can produce: a missing optional field, a hostile retry hint, an expired presigned URL.

## The public API is a contract

Every export, method, option and property is used by callers outside this repo. Removing, renaming or narrowing one is a breaking change: it needs `feat!`.
