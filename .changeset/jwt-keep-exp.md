---
"@celsian/jwt": patch
---

`jwt.sign()` keeps a caller's `exp` claim. It used to replace it with now plus the default lifetime, so a payload with a past `exp` came back as a token that verifies. Passing both `payload.exp` and `expiresIn` throws.
