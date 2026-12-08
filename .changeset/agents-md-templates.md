---
"create-celsian": minor
---

Generated projects ship an `AGENTS.md` for coding agents (commands, layout, and the API rules that are easy to get wrong), with a one-line `CLAUDE.md` that imports it. Its examples are compiled and run against the real packages in CI. The Node templates add `@celsian/cli` as a dev dependency, so `npx celsian routes --json`, `openapi` and `validate` work without a download.
