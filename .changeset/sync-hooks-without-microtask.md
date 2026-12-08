---
"@celsian/core": patch
---

Synchronous lifecycle hooks, a handler's synchronous result and GET or HEAD requests no longer wait a microtask between steps. This is a timing change that code can observe.

What changes: before, every hook was awaited, even one that returned no promise, so at least one microtask ran between two hooks, between the last hook and the handler, and between the handler's result and the response being built. A callback a synchronous hook queued with `queueMicrotask()` or `promise.then()`, without returning or awaiting it, ran before the next hook started. Now the next hook runs straight away, and that callback runs at the first point the request really waits (a hook or handler that returns a promise, or reading a POST body), or after the response is built if nothing waits.

What does not change: hooks run in the same order. A hook that returns a promise, including every `async` hook, is awaited before the next one runs, and every hook after it is awaited too, as before. A hook that returns a Response or sets `reply.sent` still ends the chain, a throw or rejection still reaches the error handler, `onResponse` still runs last, and a handler that returns a promise is awaited as before.
