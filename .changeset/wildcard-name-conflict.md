---
"@celsian/core": minor
---

Registering two routes with different wildcard names at the same position (`GET /files/*path` and `POST /files/*rest`) throws, as different param names already did. The second route's wildcard used to be left `undefined` at runtime although its type said otherwise. `cors()` reuses an app's own root wildcard name for its preflight route, so `app.get('/*', ...)` registered before `cors()` keeps working. Behaviour change: an app that registers such a pair now fails at startup with a message naming both routes.
