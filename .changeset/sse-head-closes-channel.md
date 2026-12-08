---
"@celsian/core": patch
---

A HEAD request to an SSE route now closes the channel. HEAD still gets the route's status and headers and no body, but the body the route built is now cancelled instead of dropped. Before, the channel stayed open after the response and after the client left: `onClose` never ran, every later `send()` queued a frame in memory, and a hub kept the subscriber. The same applies to any streaming body a route returns under HEAD. This holds for `serve()`, `@celsian/adapter-node`, `app.inject()` and `app.fetch`.
