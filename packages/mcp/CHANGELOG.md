# @celsian/mcp

## 0.8.0

### Minor Changes

- de71000: New package: an MCP server (stdio) that gives coding agents a Celsian project's route table, OpenAPI document, request validation against route schemas, and search over the docs of the Celsian versions the project installs. Register it with `npx celsian-mcp --cwd .`.

### Patch Changes

- 3e4f51b: `celsian generate route` and `generate rpc` say how to register the generated plugin, in the file and on stdout. The `@celsian/mcp` usage text names `npx celsian-mcp`, as its README does.
- eb3cf86: Document which inspection commands execute project code. Mark MCP project inspection tools as capable of side effects and keep the documentation tools read-only.
- 0cd357c: `validate_request` accepts a body sent as a JSON-encoded string. It was encoded a second time, so `'{"name":"Ada"}'` reached `celsian validate` as a JSON string literal and every object schema reported it invalid. A string that is not JSON is still sent as a string value.
- f963b56: Generate starter-specific validation examples and document the exit codes and JSON for schema rejections and command errors. Show each section heading once in MCP docs search.
- Updated dependencies [371c9f1]
- Updated dependencies [8726f8a]
- Updated dependencies [8184afe]
- Updated dependencies [029a05a]
- Updated dependencies [07b48d0]
- Updated dependencies [545ddc8]
- Updated dependencies [dc62b62]
- Updated dependencies [09538f3]
- Updated dependencies [bd4e5df]
- Updated dependencies [23c8ece]
- Updated dependencies [3e4f51b]
- Updated dependencies [30b7e05]
- Updated dependencies [ae88fa6]
- Updated dependencies [eb3cf86]
- Updated dependencies [430f095]
- Updated dependencies [a3e2443]
- Updated dependencies [7c2137f]
- Updated dependencies [f963b56]
- Updated dependencies [c16b3cc]
  - @celsian/cli@0.8.0
