---
"@celsian/jwt": patch
---

The JWT guard accepts the `Bearer` scheme in any letter case. `Authorization: bearer <token>` was rejected with 401 even though auth schemes are case-insensitive (RFC 9110). More than one space between the scheme and the token is accepted too.
