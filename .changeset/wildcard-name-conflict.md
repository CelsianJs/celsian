---
"@celsian/core": minor
---

Registering two routes with different wildcard names at the same position (`GET /files/*path` and `POST /files/*rest`) throws, as it does for conflicting `:param` names. The error names both routes. Handlers infer named wildcard parameters in TypeScript. A CORS preflight route can share a wildcard position without claiming a parameter name.
