---
"@celsian/core": patch
---

`reply.header()` now also throws for a control character other than HTAB, or DEL, in the value (RFC 9110 field values; the same rule as Node's HTTP writer). Before, `app.inject()` and other fetch runtimes answered 200 with the header, while `serve()` on Node answered its fallback 500 with the status line `500 OK`. Now every runtime gives the app's normal 500 through its error handling.

The fallback 500 that `serve()` and `@celsian/adapter-node` send when Node refuses a response header (for example one assigned straight to `reply.headers`) now has the status line `500 Internal Server Error` and drops any header the failed response had already staged.
