---
"@celsian/core": patch
"@celsian/adapter-node": patch
---

Faster request handling under `serve()` on Node, with no API change. The Node adapter now builds the Web `Request`, its body stream and its abort signal only when a handler or hook uses them, instead of on every request. `request.url`, `request.method` and `request.headers` come straight from the Node request. Everything a handler could do with the request before still works, including reading the body or the signal late. A request body the app never reads no longer holds up the next request on a keep-alive connection: Node discards it after the response, as it does for any Node server.

`serve()` from `@celsian/adapter-node` now hands the app the same lazy request, so it gets the same gain. Its options, its 400 answers for malformed targets and the URL and `Host` it reports are unchanged.

JSON and text request bodies are now read straight from the Node request instead of through a Web stream. The body limit, the 413 response, what a handler sees when it reads the body again, and the keep-alive behaviour after an oversized body are unchanged.

Server-Sent Events from `createSSEStream()` and `createSSEHub()` are written straight to the Node response instead of through a Web stream. Headers, event framing, heartbeats, `onClose` when the client leaves and `channel.response` are unchanged, and the response body still works as a Web stream wherever something reads it (`inject()`, Bun, Deno, Workers, a plugin that wraps the body).

A `reply.json()`, `reply.send()` or `reply.html()` response that an `onSend` hook adds headers or cookies to is still written in one piece on Node, now with a `Content-Length` header instead of chunked transfer encoding.
