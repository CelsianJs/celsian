---
"@celsian/core": patch
---

Reduce allocations when parsing JSON request bodies by removing blocked keys from the parsed value in place. Nested objects and arrays still receive the same prototype-pollution checks.
