---
"@celsian/core": patch
---

Build the timeout-aware `request.signal` only when something reads it. Combining the transport signal with the request timeout through `AbortSignal.any()` cost about 5µs on every request on Node 26, and almost no handler reads `request.signal`. In-process `app.handle()` CPU per request drops 13 to 30% on the benchmark routes, and main-thread CPU per request over Node HTTP drops 3 to 10%. The signal behaves as before, including when it is first read after the timeout or the client disconnect has already happened.
