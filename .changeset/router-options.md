---
"@celsian/core": minor
---

`createApp({ router: { ignoreTrailingSlash, strictParams } })` configures the app's router. Both options existed on `Router` and were described as configurable, but the app always built its router with the defaults. `RouterOptions` is exported.
