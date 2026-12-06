---
"@celsian/core": patch
"@celsian/schema": patch
---

Fewer allocations per request, with no change in behaviour. Query strings made only of ASCII characters are parsed without `URLSearchParams`, with the same result; anything else still goes through `URLSearchParams`. Cookies and the headers an `onSend` hook adds reach a fast response without intermediate `Headers` copies. `reply.header()` settles a valid value with one check. Request and reply decorations are applied without an array per entry. The TypeBox adapter no longer casts input to an Object schema that it has just checked, since the cast returns it unchanged.
