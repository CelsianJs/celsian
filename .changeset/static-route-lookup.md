---
"@celsian/core": patch
---

Speed up exact static-route matches by looking up the request pathname before canonicalization. Parameter and wildcard lookups also avoid redundant path splitting.
