---
"@celsian/cli": minor
"@celsian/core": minor
---

Make the CLI dependable for scripts and coding agents. Every command now has its own `--help` that prints its flags and does nothing else (`celsian dev --help` used to start the dev server and `celsian build --help` ran a build). Unknown flags are errors instead of being ignored, and every failure exits 1: a missing entry for `routes` or `dev`, an app that fails to load, or a file `generate` will not overwrite all used to exit 0. New commands: `celsian openapi` prints the app's OpenAPI document (the served one when the app registers `openapi()`, generated otherwise) and `celsian validate <method> <path>` checks a request against its route's schemas without running hooks or handlers. `routes`, `openapi`, `validate`, `generate` and `create` take `--json`, and colors respect `NO_COLOR`, `FORCE_COLOR` and non-terminal output. `celsian generate` turns `user-profile` into the identifier `userProfile` (it used to write a file that did not parse) and rejects names that are not a safe file name. `@celsian/core` exports `generateOpenAPISpec(routes, options)`, the generator behind the `openapi()` plugin.
