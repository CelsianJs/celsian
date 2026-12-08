---
"@celsian/core": patch
---

A reply helper called without `return` now sends what it built. `reply.status(201).json(item)` with no `return` used to answer 201 with an empty body, and a hook that called `reply.unauthorized()` without returning it sent a 401 with no error document. Headers that a `preSerialization` hook sets on the reply are now applied to the response; they used to arrive only when an `onSend` hook was also registered.
