---
"@celsian/core": minor
"@celsian/cache": minor
---

A `SameSite=None` cookie is always `Secure`. `serializeCookie()`, `reply.cookie()` and the session store add `Secure` to it even over plain HTTP, where the default would leave it off, and throw on `{ sameSite: "none", secure: false }`. Browsers drop a `SameSite=None` cookie that is not `Secure`, so it used to be set and then silently never stored. The session store now parses and serializes its cookie with core's `parseCookies()` and `serializeCookie()` instead of its own copies, so its `Set-Cookie` attributes come in core's order.

A session still selects the first cookie with its configured name when multiple cookies share that name.
