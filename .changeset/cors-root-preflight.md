---
"@celsian/core": patch
---

`cors()` answers a preflight to `/` with 204 and its CORS headers. Its preflight route was `OPTIONS /*path`, which needs at least one path segment, so a preflight to the root got 405 and the browser blocked the request. An app that registers its own `OPTIONS /` before `cors()` keeps it.
