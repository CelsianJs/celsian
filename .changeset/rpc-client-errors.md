---
"@celsian/rpc": minor
---

The RPC client checks the response before trusting it. A response that is not an RPC result (a 404 from a wrong `baseUrl`, a proxy's 502, an HTML login page) rejects with an `RPCError` whose `code` is `HTTP_ERROR` or `INVALID_RESPONSE` and whose message names the HTTP status. It used to give an `RPCError` with an empty message and no code, or a JSON parse error. `RPCError` gains a `status` property.
