---
"@celsian/adapter-node": minor
---

`serve()` from `@celsian/adapter-node` returns the listening `http.Server`, so the caller can close it. It used to return nothing, leaving no way to shut the server down. The README and JSDoc now describe it as the minimal Node runner, with a shutdown example, and point production processes at `serve()` from `@celsian/core`.
