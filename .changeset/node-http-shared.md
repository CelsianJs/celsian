---
"@celsian/core": patch
"@celsian/adapter-node": patch
---

`serve()` and `@celsian/adapter-node` now share one copy of the static-file handler, the fallback error writer and request-target parsing, through the new internal subpath `@celsian/core/internal/node-http`. No behaviour change.
