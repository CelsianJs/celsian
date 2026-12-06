---
"@celsian/core": patch
---

`serve()` on Node, and `@celsian/adapter-node`, now send a response header character from U+0080 to U+00FF (for example `reply.header("x-name", "café")` or a no-break space) as its single Latin-1 byte whatever the body is. Before, a response with a string body, which includes every `reply.send(string)`, `reply.json()`, `reply.html()` and returned object, sent that character as two UTF-8 bytes, so a client read `cafÃ©`. `app.inject()`, the other runtimes, and Node responses with a byte, streamed or empty body already sent the single byte. Responses whose header values are all ASCII are written exactly as before.
