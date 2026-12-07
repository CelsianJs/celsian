---
"@celsian/core": patch
---

On Node 26, `response.textStream()` on a response built by `reply.json()`, `reply.send()` or a returned value under `serve()` returned an empty stream, because the Node fast path builds those responses without a body stream and its body-reader overrides did not cover `textStream`, which undici added in Node 26. It now returns the body like `text()`. The overrides are now an explicit list, and a contract test fails when undici's `Request` or `Response` gains a member that `serve()`'s lazy request or fast response does not handle.
