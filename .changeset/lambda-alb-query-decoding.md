---
"@celsian/adapter-lambda": patch
---

Query strings from an ALB event are decoded once, as from API Gateway. An ALB passes query keys and values still percent-encoded, and the adapter used to encode them again, so `?q=a%20b` reached the handler as `req.query.q === "a%20b"` behind an ALB and `"a b"` behind API Gateway.
