---
"@celsian/cli": patch
---

`celsian validate` (and the MCP `validate_request` tool, which runs it) matches the path with core's own `Router`, loaded from the project's `@celsian/core`, instead of a copy of its rules. It now agrees with the app on every path: `//users/me` and `/users//12` are no route (the copy matched them while the app answers 404), `/users/./me` is `/users/me` as in a real request, and the "it accepts ..." list is the `Allow` header core sends, so it names `HEAD` wherever `GET` is registered.
