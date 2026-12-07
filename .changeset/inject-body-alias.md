---
"@celsian/core": minor
"create-celsian": patch
---

`app.inject({ body })` now sends the body, as another name for `payload` (Fastify's inject accepts it too). It used to be ignored, so the request went out empty and the route saw no body. Passing both `payload` and `body` throws. llms.txt, the scaffolded AGENTS.md and CLAUDE.md say so.
