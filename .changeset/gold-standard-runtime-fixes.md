---
"@celsian/core": patch
"@celsian/adapter-lambda": patch
"@celsian/adapter-bun": patch
"@celsian/adapter-deno": patch
"@celsian/adapter-node": patch
"@celsian/cache": patch
"@celsian/ws-redis": patch
"@celsian/cli": patch
"create-celsian": patch
---

Runtime and tooling fixes:

- `@celsian/adapter-lambda`: return `400` on malformed host/URL headers, preserve empty-string header values, and add a default export.
- `@celsian/core`: export the `./plugins/upload` subpath, guard `process` access in `serve()` and `loadConfig()` for edge runtimes, and support RFC 9110 `If-None-Match` lists, wildcards, and weak comparisons in `withETag()`.
- `@celsian/ws-redis`: clear the pending subscribe promise on failure so transient Redis subscription failures can be retried.
- `@celsian/cache`: make `CacheError` extend `CelsianError`.
- `@celsian/adapter-bun`, `@celsian/adapter-deno`, and `@celsian/adapter-node`: tighten Bun WebSocket per-IP connection slot release, validate `PORT` env parsing against `NaN` and out-of-range values, and give `serveDeno()` a typed `DenoHttpServer` return handle.
- `@celsian/cli` and `create-celsian`: install production-only dependencies in generated Dockerfiles, debounce `celsian dev` restarts and keep watching after non-signal child exits, declare optional `esbuild` peerDependency, and align `AGENTS.md` error-hiding wording with `exposesErrorDetails()`.
