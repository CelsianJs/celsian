---
"@celsian/core": minor
"@celsian/rpc": minor
---

One environment rule everywhere, exported from core as `isProduction()` and `exposesErrorDetails()`.

- Production is `NODE_ENV` or `CELSIAN_ENV` equal to `production`. `CELSIAN_ENV=production` now also makes `serve()` bind `0.0.0.0` by default, as `docs/deployment.md` already said.
- 5xx error bodies carry the error's own message and stack only when `NODE_ENV` or `CELSIAN_ENV` is `development` or `test`. With neither set they are sanitized to `Internal Server Error`. This covers thrown errors, `HttpError`, `reply.internalServerError()` and `reply.serviceUnavailable()`, and `@celsian/rpc` procedure errors. Before, a thrown `Error` sent its message and stack whenever `NODE_ENV` was not `production`. To see details locally, set `NODE_ENV=development`.
