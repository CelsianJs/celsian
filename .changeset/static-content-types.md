---
"@celsian/core": minor
"@celsian/adapter-node": patch
---

Files served from `staticDir` (core's `serve()` and `@celsian/adapter-node`) get the same content type as `reply.sendFile()` gives them. Text types now name `charset=utf-8` (`text/html; charset=utf-8` instead of `text/html`), the extension is matched in any case, and `.jpeg`, `.gif`, `.webp`, `.pdf`, `.zip`, `.csv`, `.xml`, `.txt` and `.mp4` get their real type instead of `application/octet-stream`.
