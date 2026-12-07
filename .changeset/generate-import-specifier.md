---
"@celsian/cli": patch
---

`celsian generate route` and `generate rpc` import `PluginFunction` from `celsian` in a project that depends on the umbrella package and not on `@celsian/core`, as the basic, rest-api and rpc-api scaffolds do. The generated file used to import `@celsian/core`, which those projects do not install, so it did not type-check.
