---
"@celsian/cli": minor
---

`celsian deploy --json` prints one document: `{ ok, target, generated, skipped, adapterPackage, nextStep, warnings }`, and failures report `NO_PLATFORM`, `UNKNOWN_TARGET`, `PLATFORM_CLI_NOT_FOUND`, `BUILD_FAILED` or `DEPLOY_FAILED`. `--json` cannot be combined with `--deploy`, because the platform CLI writes to the same stdout. The docker next-step hint names the image after the project's package.json name (or its directory) instead of `my-api`.
