---
"@celsian/core": patch
"@celsian/adapter-vercel": patch
---

Pass the optional Node `ServerResponse` to `nodeToWebRequest` when a handler can end the response directly. Request abort listeners now detach when that response finishes, including native static-file and fallback responses on keep-alive connections. The Vercel Node adapter passes its response to the bridge.
