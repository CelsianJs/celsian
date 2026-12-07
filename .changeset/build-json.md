---
"@celsian/cli": minor
---

`celsian build --json` prints one JSON document: the entry, the options used, each output file with its size, esbuild's warnings, the count of elided side-effect-only imports and the duration. A failure prints `{ ok: false, error }` with the new codes `ESBUILD_NOT_INSTALLED` or `BUILD_FAILED`, and exits 1. Output without `--json` is unchanged.
