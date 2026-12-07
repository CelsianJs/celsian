---
"create-celsian": patch
---

The rest-api and rpc-api templates answer `GET /health`, which the Fly and Railway configs from `celsian deploy` probe. Every template now has it.
