---
"@celsian/mcp": patch
---

`validate_request` accepts a body sent as a JSON-encoded string. It was encoded a second time, so `'{"name":"Ada"}'` reached `celsian validate` as a JSON string literal and every object schema reported it invalid. A string that is not JSON is still sent as a string value.
