---
paths:
    - 'test/**'
---

# Tests

## The hub's cases come first

Behaviour every Lakeview SDK shares is a conformance case in the hub, not a test here. A test here covers what a case cannot show (the token staying out of errors, a download leaving no partial file) or what only this SDK has (camelCase models, the Node entry point).

## Test our rules, not the runtime's

A test covers behaviour the SDK owns: the request it sends, how it reads an answer, which error a failure becomes, how polling and retries pace themselves. `fetch`, streams and the type checker get no test.

## One behaviour, one test

Before adding a test, grep for one that already covers the behaviour.

## Shared setup lives in test/support

A helper two test files use lives in `test/support/`, not copied into each file. A fixture for a wire resource holds every field the spec says is always sent, so the SDK's own read proves it.

## A test must be able to fail

Arrange nothing the code under test is meant to do. Break the line the test is about and the test goes red.

## Assert the thing the test is about

Assert the record the test is about: its id, the field the code read, the body the request sent. A count passes when the wrong row comes back, so it is never the only assertion.

## Two of each row in a list

A test of a list fakes at least two rows that differ, and asserts each one's id in order.
