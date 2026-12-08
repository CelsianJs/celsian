---
"@celsian/cli": patch
"create-celsian": patch
"@celsian/adapter-fly": minor
"@celsian/adapter-railway": minor
---

Generated Dockerfiles and the SAM template use Node 24 (`node:24-alpine`, `node:24-slim`, `nodejs24.x`), an LTS line. Node 20 reached end of life on 2026-04-30. `flyAdapter()` and `railwayAdapter()` default `nodeVersion` to `"24"` and `healthCheckPath` to `/health`, the route `app.health()` serves (it was `/api/health`, which no template serves). The Railway Dockerfile's `HEALTHCHECK` uses `healthCheckPath` instead of a fixed `/api/health`, and installs with `--omit=dev`.
