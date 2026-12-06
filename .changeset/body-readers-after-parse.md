---
"@celsian/core": minor
---

The request body readers work after Celsian parsed the body. `await req.text()`, `req.json()`, `req.formData()`, `req.arrayBuffer()`, `req.blob()`, `req.bytes()`, `req.body` and `req.clone()` in a handler for a JSON, form, multipart or `text/*` request used to fail with 500 "Body is unusable", because the parser had already read the body. The parser now keeps the bytes it read and the readers replay them, any number of times, on `serve()`, `@celsian/adapter-node`, `app.handle()` and `app.inject()`. `req.bodyUsed` is `false` for such a request (it was `true`). `req.bytes()` exists on the request now. A request whose body is not parsed reads straight from the connection as before.
