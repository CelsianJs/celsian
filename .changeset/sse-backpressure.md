---
"@celsian/core": minor
---

SSE channels have backpressure. `channel.send()` returns `false` once frames queue for a client that is not reading (16 KiB by default, the `highWaterMark` option), `await channel.drain()` waits until they have gone out, and `channel.bufferedAmount` reports the queued bytes. A client more than `maxBufferedBytes` behind (8 MiB by default) is disconnected and its queue dropped, so a stalled client can no longer grow server memory without bound. Frames for a client that keeps up are unchanged. Works on `serve()` and `@celsian/adapter-node` (Node response buffer) and on the Web stream path used by Bun, Deno and Workers.
