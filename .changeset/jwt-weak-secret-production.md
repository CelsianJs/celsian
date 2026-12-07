---
"@celsian/jwt": minor
---

In production (`NODE_ENV` or `CELSIAN_ENV` is `production`), `jwt()` and `createJWTGuard()` throw for an HS* secret shorter than 32 bytes, which can be brute-forced offline from a captured token. Pass `allowWeakSecret: true` to accept one. Outside production a short secret still only warns.
