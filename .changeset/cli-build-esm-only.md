---
"@celsian/cli": patch
---

`celsian build --format cjs` and `--format iife` now stop before bundling with a usage error that says why: Celsian packages are ESM and `@celsian/schema` loads TypeBox with a top-level await, which a cjs or iife bundle cannot contain. Both formats used to fail every time with `BUILD_FAILED` after a full esbuild run. `esm` stays the default and the only format.
