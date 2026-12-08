---
"@celsian/core": minor
"@celsian/rpc": minor
"@celsian/compress": patch
"@celsian/adapter-lambda": patch
---

Built-in Content-Type checks compare the media-type essence (`type/subtype`, lowercased, parameters dropped) through `mediaTypeEssence()`, with `isJsonMediaType()` and `isFormMediaType()`. Body parsing, `upload()`, response-schema validation, `@celsian/rpc`, `@celsian/compress` and the Lambda adapter use these checks.

Behaviour changes:
- `text/plain; charset=application/json` is text, not JSON. A cross-origin page can send it without a CORS preflight, and core used to parse it as JSON.
- `Application/JSON` and `+json` types such as `application/merge-patch+json` are parsed as JSON. They used to be left unparsed and fail validation with `Required`.
- `addContentTypeParser()` matches the type/subtype case-insensitively. Registrations with matching parameter text take precedence over unqualified registrations. Parameter values retain their case, and a qualified prefix must end at a parameter boundary.
- `@celsian/rpc` now has `@celsian/core` as a peer dependency.
