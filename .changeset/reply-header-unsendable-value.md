---
"@celsian/core": patch
---

`reply.header()` now throws when the value holds a NUL or a character above U+00FF, which no runtime can send in a header. The request gets the app's normal 500 through its error handling: `onError` runs once, a custom error handler is used, and the bad header is not on the 500. Before, `app.handle()` and `app.inject()` rejected instead of answering, because the error path applied the same bad header again, and `serve()` answered with its bare fallback 500. CR and LF are still stripped as before.
