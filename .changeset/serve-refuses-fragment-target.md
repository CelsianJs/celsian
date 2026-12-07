---
"@celsian/core": minor
---

`serve()` answers 400 to a request target that contains `#` or `\`, as `@celsian/adapter-node` already did. RFC 9112 allows neither in a request-target. Before, `serve()` routed `GET /a\b` as `/a/b` and answered `GET /admin#x` with 404. Clients never send either (browsers and fetch strip the fragment and encode the backslash), so only hand-built requests see the change.
