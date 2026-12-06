---
"@celsian/core": patch
---

Faster request handling under `serve()` on Node, with no API change. The Node adapter now builds the Web `Request`, its body stream and its abort signal only when a handler or hook uses them, instead of on every request. `request.url`, `request.method` and `request.headers` come straight from the Node request. Everything a handler could do with the request before still works, including reading the body or the signal late. A request body the app never reads no longer holds up the next request on a keep-alive connection: Node discards it after the response, as it does for any Node server.
