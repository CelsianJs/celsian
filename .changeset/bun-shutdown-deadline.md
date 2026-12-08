---
"@celsian/core": patch
---

On Bun 1.4+, stop accepting connections and start app cleanup while active requests drain. Requests can finish in response to `onShutdown`. Connections still active at `shutdownTimeout` are closed, and setting it to `0` closes them immediately.
