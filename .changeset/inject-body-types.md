---
"@celsian/core": minor
---

`inject()` sends `FormData`, `URLSearchParams`, `Blob`, `ArrayBuffer`, typed arrays and `ReadableStream` payloads as they are, with the content type `fetch()` would use (multipart with its boundary, urlencoded, the Blob's type, `application/octet-stream` for bytes). It used to JSON-encode them: FormData and Blob became `{}` and a `Uint8Array` became `{"0":1,...}`. `req.files` and `req.fields` are now typed by `upload()` through module augmentation, so handlers no longer cast them.
