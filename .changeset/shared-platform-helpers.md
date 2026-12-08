---
"@celsian/core": patch
"@celsian/adapter-cloudflare": patch
"@celsian/adapter-vercel": patch
---

The cron-job selection and runner that adapter-cloudflare and adapter-vercel each carried, and the constant-time comparisons in `csrf()` and adapter-vercel, now live once in core under the internal subpath `@celsian/core/internal/platform`. No behaviour change.
