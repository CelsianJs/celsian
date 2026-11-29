---
"@celsian/core": patch
---

Changing a root logger's level now updates filtering for existing child loggers, including request loggers. CORS preflight responses now include Access-Control-Request-Headers in Vary when they reflect the requested headers.

Setting bodyLimit to zero now also allows JSON and text requests that include a Content-Length header.
