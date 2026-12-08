---
"@celsian/core": minor
"@celsian/rpc": minor
"@celsian/jwt": minor
"@celsian/adapter-vercel": minor
"@celsian/adapter-fly": minor
"@celsian/adapter-railway": minor
---

Security and runtime behavior hardening for 0.8.0:

- `@celsian/rpc`: disable `/_rpc/openapi.json` and `/_rpc/manifest.json` introspection by default unless `NODE_ENV`/`CELSIAN_ENV` is `development` or `test` (matching `exposesErrorDetails()`), or explicitly opted in via `introspection: true`.
- `@celsian/adapter-vercel`: default `createVercelHandler` to `trustProxy: false` and require both `trustProxy: true` and an explicit `trustedHosts` allowlist before accepting `x-forwarded-host` (matching `@celsian/core`), returning `400` on malformed authorities or request targets.
- `@celsian/core`: use RFC 6265 first-value-wins precedence in `parseCookies()`; roll back `transactionLifecycle()` on any `>= 400` response (not only thrown errors) with `onResponse` safety cleanup; reject `Origin: null` in `csrf()`; run `onSend` hooks on early hook short-circuits and always merge reply headers on early returns; default static HTML responses to `Cache-Control: no-cache`.
- `@celsian/jwt`: reject empty HMAC secrets in `jwt()`.
- `@celsian/adapter-fly` and `@celsian/adapter-railway`: honor `buildEnd({ serverEntry })` (defaulting to `dist/index.js`), copy `package.json` and root or nested server entries, validate interpolated config/Dockerfile values, and run Railway Docker images as non-root `celsian`.
