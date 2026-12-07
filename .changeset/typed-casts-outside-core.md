---
"@celsian/rpc": patch
"@celsian/jwt": patch
"@celsian/schema": patch
"@celsian/adapter-cloudflare": patch
"@celsian/adapter-lambda": patch
---

Internal: replaced `as unknown as` casts with typed reads (`Reflect.get`, typed intersections) or removed them where the types already matched. No behaviour change.
