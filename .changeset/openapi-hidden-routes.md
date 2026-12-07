---
"@celsian/core": minor
---

Generated OpenAPI documents no longer list the CORS preflight routes (`OPTIONS /{path}` and `OPTIONS /`). Any route can opt out the same way with `openapi: { hidden: true }`. This applies to the `openapi()` plugin and to `celsian openapi`.
