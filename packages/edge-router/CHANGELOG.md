# @celsian/edge-router

## 0.3.20

### Patch Changes

- Updated dependencies [99ea00f]
- Updated dependencies [a711cf3]
- Updated dependencies [840d890]
- Updated dependencies [dc62b62]
- Updated dependencies [26c2491]
- Updated dependencies [6176c2d]
- Updated dependencies [7f62aa2]
- Updated dependencies [f8af5be]
- Updated dependencies [c6d4fc5]
- Updated dependencies [2413453]
- Updated dependencies [30b7e05]
- Updated dependencies [30b7e05]
- Updated dependencies [ada1a39]
- Updated dependencies [1f62a02]
- Updated dependencies [d8c92e6]
- Updated dependencies [27480df]
- Updated dependencies [8cfb363]
- Updated dependencies [ae88fa6]
- Updated dependencies [b998ce8]
- Updated dependencies [474603b]
- Updated dependencies [4eb943c]
- Updated dependencies [55b1800]
- Updated dependencies [26b5813]
- Updated dependencies [a3e2443]
- Updated dependencies [4a46df7]
- Updated dependencies [703eaf3]
- Updated dependencies [a318970]
- Updated dependencies [6e9f9cc]
- Updated dependencies [79c114d]
- Updated dependencies [24c3de9]
- Updated dependencies [b237431]
- Updated dependencies [ab088c0]
- Updated dependencies [3fbadea]
- Updated dependencies [2c42135]
- Updated dependencies [09bb4ec]
- Updated dependencies [d039228]
- Updated dependencies [8df648e]
- Updated dependencies [0507dde]
- Updated dependencies [dc09a7f]
- Updated dependencies [423608f]
- Updated dependencies [e69129c]
- Updated dependencies [77c368c]
- Updated dependencies [099020c]
- Updated dependencies [9dffcc2]
- Updated dependencies [26b43af]
- Updated dependencies [df9e476]
- Updated dependencies [4c7f0e6]
  - @celsian/core@0.8.0

## 0.3.19

### Patch Changes

- Updated dependencies [0a8bbe3]
- Updated dependencies [b95eb20]
  - @celsian/core@0.7.0

## 0.3.1

### Patch Changes

- 5d0dc35: Security, reliability, and DX improvements from comprehensive product audit.

  **Security**: Rate limiter uses rightmost XFF IP and throws when disabled. Edge router blocks SSRF to internal IPs, prevents ReDoS, validates route patterns. CORS throws on wildcard+credentials. Redirect validates URLs. Body parsing stream-limits chunked requests.

  **Reliability**: Structured logging for fire-and-forget hooks. SSE auto-close for stale channels. Cron/rate-limit timers unref'd. Task worker stop has deadline. WebSocket upgrade auth callback.

  **DX**: `TypedRouteOptions` for typed `parsedBody` in `app.route()`. Cache key Vary header support.
