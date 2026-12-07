---
"@celsian/core": patch
---

Count pending SSE frames in UTF-8 bytes and enforce the buffer cap independently of the high-water mark, including for keepalive frames.
