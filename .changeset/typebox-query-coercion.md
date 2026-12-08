---
"@celsian/core": minor
"@celsian/schema": minor
---

TypeBox query and path params are converted to the types the schema declares. A querystring schema with `Type.Number()` used to reject `?page=3` with 400 ("Expected number"), because query values are strings. `@celsian/core` now runs the new `coerceToSchema` from `@celsian/schema` on `schema.querystring` and `schema.params` before validating: numeric strings become numbers for `Type.Number()` and `Type.Integer()`, `true`/`false`/`1`/`0` become booleans for `Type.Boolean()`, and arrays of those convert each value. A value that does not convert still fails with 400. Zod and Valibot schemas are unchanged (use `z.coerce.number()`).
