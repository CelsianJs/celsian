---
"@celsian/cli": minor
"create-celsian": minor
---

`celsian create --json` reports why scaffolding failed: `INVALID_NAME`, `UNKNOWN_TEMPLATE` or `DIRECTORY_NOT_EMPTY`. All three used to share one code, `SCAFFOLD_FAILED`. `ScaffoldError` from `create-celsian` carries the same value as `code`.

Behaviour change: scripts that matched `SCAFFOLD_FAILED` from `celsian create --json` now see the specific code.
