---
"@celsian/cache": minor
"@celsian/compress": minor
"@celsian/jwt": minor
"@celsian/rate-limit": minor
"@celsian/queue-redis": minor
"@celsian/ws-redis": minor
"@celsian/adapter-cloudflare": minor
"@celsian/adapter-fly": minor
"@celsian/adapter-lambda": minor
"@celsian/adapter-node": minor
"@celsian/adapter-railway": minor
"@celsian/adapter-vercel": minor
---

Plugins and adapters declare `@celsian/core` as a peer dependency instead of pinning their own copy. On version skew npm installed two copies of core, and `instanceof HttpError` in the app's error handler failed for errors a plugin threw. Install `@celsian/core` (or `celsian`) next to them, as every template already does. npm 7+ and pnpm install a missing peer automatically.
