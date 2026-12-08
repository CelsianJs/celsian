---
"@celsian/core": patch
"@celsian/jwt": patch
"@celsian/rate-limit": patch
"@celsian/adapter-bun": patch
"@celsian/adapter-cloudflare": patch
"@celsian/adapter-deno": patch
"@celsian/adapter-lambda": patch
"@celsian/adapter-vercel": patch
---

Every built-in error body now carries a machine-readable `code`, as docs/errors.md promises. The JWT guard's 401s go through `reply.unauthorized()` (`UNAUTHORIZED`, plus `statusCode`). The CSRF 403s are `CSRF_ORIGIN_MISMATCH` or `CSRF_TOKEN_MISMATCH`, both listed in docs/errors.md. The rate-limit 429 is `TOO_MANY_REQUESTS`. The adapters' 500 fallbacks are `INTERNAL_SERVER_ERROR`, and the Vercel cron handler's 401 and 503 are `UNAUTHORIZED` and `SERVICE_UNAVAILABLE`. Fields were only added; none changed.
