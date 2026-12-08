---
"@celsian/core": patch
"@celsian/adapter-node": patch
"@celsian/cache": patch
---

Core's cross-package helpers now live under `@celsian/core/internal/*`: `internal/node-request` (used by `@celsian/adapter-node`) and `internal/fetch-representation` (used by `@celsian/cache` and `@celsian/edge-router`). They are not public API. `@celsian/core/fetch-representation` stays as a deprecated alias for packages built against 0.7.0.
