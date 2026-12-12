---
paths:
    - 'src/**'
    - 'test/**'
---

# Domain language

## Wire names come from the spec

Lakeview owns the vocabulary. A model property or a parameter is the camelCase of the field in `openapi/v1.json`, never a synonym. A method name is the one `names.json` gives its operation, so it reads the same in every Lakeview SDK.

## Domain names come from Lakeview's glossary

Every domain name a change introduces is a term Lakeview's docs use: Daily Row, not daily stat; API Token, not API key; Team, not account. A wire name the spec fixes (`api_key`, `not_matching_fields`) stays as the spec spells it, and the prose around it uses the glossary term.

## One name per thing

A thing has one name in every file. A parameter that carries a restream destination's id is `restreamDestinationId` in the generator, the method and the test.
