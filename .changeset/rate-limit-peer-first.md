---
"@celsian/core": minor
"@celsian/rate-limit": minor
---

`trustedProxies` starts at the transport peer, independently of `createApp({ clientIp })`. It reads forwarding headers only when that peer is a declared proxy. A connection with no usable peer address shares the unidentified bucket. Core exports `getRemoteAddress(request)` for plugins that need the transport address.

List every trusted proxy hop. For runtimes without a transport address, use a `keyGenerator` based on application identity or on a `clientIp` configuration backed by trusted infrastructure.
