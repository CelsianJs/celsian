---
"@celsian/core": patch
---

`reply.header()` now drops leading and trailing spaces and tabs from the value, the way fetch `Headers` does. `app.inject()` and the fetch runtimes already sent `x-pad: padded`, while `serve()` on Node sent the spaces. Inner whitespace and U+00A0 are kept.
