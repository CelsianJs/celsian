---
"@celsian/schema": patch
"@celsian/rpc": patch
"@celsian/core": patch
---

`fromTypeBox()` and `fromValibot()` take `unknown` instead of `any`, and the RPC client, the analytics plugin and `serve()` no longer use `any` internally. Any schema value is still accepted. No behaviour change.
