---
"@celsian/core": minor
"create-celsian": patch
---

In production (`NODE_ENV` or `CELSIAN_ENV` is `production`), `csrf()` throws when no `secret` (or an empty one) is configured. A random per-process secret made tokens fail across instances behind a load balancer and after every restart or serverless cold start. Pass `allowEphemeralSecret: true` to keep the per-process secret on a single long-running instance. The full template reads `CSRF_SECRET`, and its `.env.example` documents it.
