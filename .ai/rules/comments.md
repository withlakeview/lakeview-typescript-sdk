---
paths:
    - 'src/**'
    - 'test/**'
    - 'scripts/**'
---

# Comments

## Comments a newcomer can read

Write a comment or docblock only for a _why_ the code can't say, or a type the static analyser can't infer (a generic, a cast the checker cannot follow). Names, types and lakeview's GLOSSARY.md already say _what_ a thing is. A precondition becomes code: take the value as an argument, type it, or check it.

Write each comment for a developer who is new to this file and reads only the comment and the code under it. If they would have to open another file or set a breakpoint to follow it, rewrite it. If it tells them nothing the code doesn't, delete it.

- Plain words. Say what happens in concrete terms, then why.
- One idea per sentence. Split a sentence that carries a "so", a "because" and an "unless" at once.
- No private shorthand ("terminal path", "the gate", "slot", "streak", "re-arm", "tick"). A domain term is fine if lakeview's GLOSSARY.md defines it; anything else gets plain words.
- Say it positively. "Stays quiet until it recovers", not "does not re-alert unless a non-degraded reading".
- Name the consequence: what leaks, breaks or floods if someone changes this line.
- No history: no ticket or PR numbers, no "now", "previously", "used to", "new".
- Short: most comments are one to three sentences. A docblock states the contract (what goes in, what comes out, what it promises), not the steps.

Before:

    // The stream already holds its slot or plan and nothing expires it, so every
    // failure here releases it, through the same terminal path a webhook would use.

After:

    // By now the stream has reserved capacity, and nothing will free it
    // automatically. So any failure here must release it ourselves, using
    // the same code a provider's failure webhook uses.

Before:

    // Alerts once per streak, re-arming only after a healthy tick, so a persistently
    // degraded stream does not spam the log. A missing encode_speed (older box, or
    // not yet sampled) is not a sub-real-time reading.

After:

    // Logs once when a stream starts encoding too slowly, and stays quiet
    // until it recovers, so a stream that stays slow doesn't flood the log.

## Comment style

No em dashes. When you rewrite a comment, keep its live code references (`{@link ...}`, `@param`).
