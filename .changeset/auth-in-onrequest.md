---
"@celsian/jwt": patch
---

The docs register authentication guards as `onRequest` hooks, and explain why: schema validation runs before `preHandler`, so a `preHandler` guard let an anonymous request with a bad body get a 400 listing the schema's fields instead of a 401. The jwt README, its JSDoc, `docs/hooks.md` (new "Authentication" section), the quickstart, the plugin and Fastify migration guides, the root README and CLAUDE.md all changed.
