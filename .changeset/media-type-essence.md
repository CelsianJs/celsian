---
"@celsian/core": minor
"@celsian/rpc": minor
"@celsian/compress": patch
"@celsian/adapter-lambda": patch
---

Every Content-Type check compares the media-type essence (`type/subtype`, lowercased, parameters dropped) through one new core helper, `mediaTypeEssence()`, with `isJsonMediaType()` and `isFormMediaType()`. Body parsing, `upload()`, response-schema validation, custom content-type parsers, `@celsian/rpc`, `@celsian/compress` and the Lambda adapter all use it.

Behaviour changes:
- `text/plain; charset=application/json` is text, not JSON. A cross-origin page can send it without a CORS preflight, and core used to parse it as JSON.
- `Application/JSON` and `+json` types such as `application/merge-patch+json` are parsed as JSON. They used to be left unparsed and fail validation with `Required`.
- `addContentTypeParser()` matches on the essence in any case, and a type named inside a parameter no longer selects a parser.
- `@celsian/rpc` now has `@celsian/core` as a peer dependency.
