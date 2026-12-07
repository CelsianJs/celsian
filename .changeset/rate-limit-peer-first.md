---
"@celsian/rate-limit": minor
---

`trustedProxies` now starts at the connecting peer. A request whose peer is not one of the declared proxies is keyed on the peer, and its `X-Forwarded-For` is ignored. Before, a client that reached the app directly could send any `X-Forwarded-For` value and get a fresh bucket, or burn the bucket of the address it named. When the runtime reports no peer (`app.handle()` called directly, an AWS ALB event), the header is walked as before.

Behaviour change: an app behind a proxy that is missing from `trustedProxies` now keys every request on that proxy's address. List every proxy hop in `trustedProxies`.
