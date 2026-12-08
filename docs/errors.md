# Error Reference

CelsianJS turns thrown errors into structured JSON responses. Every error response carries a machine-readable `code` so clients can branch on the error type without parsing human messages.

## Error response shape

A caught error is serialized to JSON with a consistent shape:

```json
{
  "error": "Not Found",
  "statusCode": 404,
  "code": "NOT_FOUND"
}
```

- `error`, a human-readable message. For 5xx errors, internal messages are replaced with a generic message unless `NODE_ENV` or `CELSIAN_ENV` is explicitly `"development"` or `"test"` (and neither is `"production"`). When the environment is unset or `process` is absent (such as on Cloudflare Workers or Vercel Edge), CelsianJS fails closed and sanitizes 5xx details automatically.
- `statusCode`, the HTTP status, mirrored in the response status line.
- `code`, a stable, machine-readable string (the focus of this page).

Validation errors add an `issues` array, and when `exposesErrorDetails()` is true (`NODE_ENV` or `CELSIAN_ENV` is `"development"` or `"test"`, and neither is `"production"`), a `stack` (and any `cause`) is included. See [Error Handling](../README.md#error-handling) for how to throw and customize errors.

```typescript
import { HttpError } from '@celsian/core';

throw new HttpError(403, 'Admin access required');
// { "error": "Admin access required", "statusCode": 403, "code": "FORBIDDEN" }

// Override the code explicitly:
throw new HttpError(409, 'Email already registered', { code: 'EMAIL_TAKEN' });
```

`@celsian/rpc` answers procedure calls with its own codes (`PARSE_ERROR`, `NOT_FOUND`, ...), listed in its README. Its client rejects with `HTTP_ERROR` when a response is not RPC at all (a 404 from a wrong `baseUrl`, a proxy's 502) and `INVALID_RESPONSE` for a 2xx without a result; the `RPCError` carries the HTTP `status`.

## Codes the framework emits

These codes come from CelsianJS itself (request parsing, routing, and validation) before your handler runs, or when it throws a known error type.

| `code` | Status | Cause | Fix |
| ------ | -----: | ----- | --- |
| `VALIDATION_FAILED` | 400 | A request failed a route's `schema` (body, query, or params). The response includes an `issues` array with the failing paths. | Send input that matches the schema. Read `issues` to see which fields are wrong. |
| `INVALID_JSON` | 400 | The request had a JSON content-type but the body was not valid JSON. | Send well-formed JSON and a correct `Content-Type: application/json` header. |
| `INVALID_BODY` | 400 | The request body could not be parsed for its content-type (e.g. malformed form data). | Check the body encoding matches the `Content-Type`. |
| `MALFORMED_URI` | 400 | A matched **route parameter or wildcard** segment contained invalid percent-encoding. For a route `/p/:id`, `/p/%ZZ` is a 400. A bad escape in a path that matches no route is a plain `NOT_FOUND` 404, because decoding only happens once a route matches. | Percent-encode path segments correctly (`encodeURIComponent`). |
| `NOT_FOUND` | 404 | No route matched the request path. | Check the path and method. Use `app.getRoutes()` to list registered routes. |
| `METHOD_NOT_ALLOWED` | 405 | The path matched a route, but not for this HTTP method. | Use a method the route defines. The `Allow` header lists permitted methods. |
| `PAYLOAD_TOO_LARGE` | 413 | A body Celsian parses (JSON, form, multipart, text, or a custom content-type parser) exceeded the app's `bodyLimit` (default 1 MB). A body your handler reads itself, for a content type Celsian does not parse, is not capped. | Reduce the payload, or raise it with `createApp({ bodyLimit })` (`0` disables the check). |
| `GATEWAY_TIMEOUT` | 504 | The route's hooks, body parsing and handler did not produce a response within the app's `requestTimeout` (default 30 s). `req.signal` aborts at the same moment. | Make the work faster, stop it when `req.signal` aborts, or raise it with `createApp({ requestTimeout })`. `0` or `Infinity` disables the timeout, and values above 2^31-1 ms (about 24.8 days) are honoured as given. |
| `INVALID_PATH_PARAM` | 400 | An app created with `createApp({ router: { strictParams: true } })` (or a `new Router({ strictParams: true })`) matched a parameter that decodes to a value containing `/`, `\` or a NUL byte (for example `%2F`), which would let one segment carry a path. Off by default. | Encode the value without separators, or leave `strictParams` off if the route really accepts them. |
| `INVALID_REDIRECT` | 400 | `reply.redirect()` was given a URL that is protocol-relative (`//host`), contains control characters, does not start with `/`, `http://` or `https://`, or is an absolute URL to a host not listed in its `allowedHosts` option. Absolute URLs to other hosts are refused by default so a `?next=` value cannot become an open redirect. | Redirect to a path, or pass the target host: `reply.redirect(url, 302, { allowedHosts: ['checkout.example.com'] })`. |
| `RESPONSE_VALIDATION_FAILED` | 500 | A route that declares `schema.response` returned a body that does not match it. The response body is generic; the issues go to the app's logger (or stderr without one). | Fix the handler or the schema. Turn the check off with `createApp({ validateResponses: false })` if you only want the schema for OpenAPI. |
| `TOO_MANY_FILES` | 413 | A multipart upload handled by the `upload()` plugin had more files than its `maxFiles`. | Send fewer files, or raise `maxFiles`. |
| `FILE_TOO_LARGE` | 413 | A file in a multipart upload handled by `upload()` was larger than its `maxFileSize`. | Send a smaller file, or raise `maxFileSize` (and `bodyLimit`, which caps the whole body first). |
| `CSRF_ORIGIN_MISMATCH` | 403 | The `csrf()` plugin refused a state-changing request that the browser marks cross-site (`Sec-Fetch-Site`) from an origin outside `trustedOrigins`, or whose `Origin` is neither the app's own host nor in `trustedOrigins`. | Send the request from an allowed origin, or add that origin to `trustedOrigins`. |
| `CSRF_TOKEN_MISMATCH` | 403 | The `csrf()` plugin refused a state-changing request whose CSRF header is missing, differs from the CSRF cookie, or was not signed with the app's `secret`. | Send the cookie's token back in the CSRF header. Give every instance the same `secret`. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | A file handled by `upload()` has a type outside its `allowedMimeTypes`, or its content does not match the type it declares. | Send an allowed type, or add it to `allowedMimeTypes`. |

## Codes from `HttpError`

When you `throw new HttpError(status, message)` without an explicit `code`, CelsianJS assigns a default code from the status. The same defaults are produced internally for known statuses.

| Status | Default `code` |
| -----: | -------------- |
| 400 | `BAD_REQUEST` |
| 401 | `UNAUTHORIZED` |
| 403 | `FORBIDDEN` |
| 404 | `NOT_FOUND` |
| 405 | `METHOD_NOT_ALLOWED` |
| 408 | `REQUEST_TIMEOUT` |
| 409 | `CONFLICT` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 422 | `UNPROCESSABLE_ENTITY` |
| 429 | `TOO_MANY_REQUESTS` |
| 500 | `INTERNAL_SERVER_ERROR` |
| 502 | `BAD_GATEWAY` |
| 503 | `SERVICE_UNAVAILABLE` |
| 504 | `GATEWAY_TIMEOUT` |

Any status without a mapping defaults to `UNKNOWN_ERROR`. Pass `{ code: 'YOUR_CODE' }` to override.

## Codes from `reply` error helpers

The convenience methods on `reply` set both the status and a fixed code:

| Method | Status | `code` |
| ------ | -----: | ------ |
| `reply.badRequest()` | 400 | `BAD_REQUEST` |
| `reply.unauthorized()` | 401 | `UNAUTHORIZED` |
| `reply.forbidden()` | 403 | `FORBIDDEN` |
| `reply.notFound()` | 404 | `NOT_FOUND` |
| `reply.conflict()` | 409 | `CONFLICT` |
| `reply.gone()` | 410 | `GONE` |
| `reply.tooManyRequests()` | 429 | `TOO_MANY_REQUESTS` |
| `reply.internalServerError()` | 500 | `INTERNAL_SERVER_ERROR` |
| `reply.serviceUnavailable()` | 503 | `SERVICE_UNAVAILABLE` |

> `reply.internalServerError()` and `reply.serviceUnavailable()` fail closed and replace the message with a generic one unless `NODE_ENV` or `CELSIAN_ENV` is `"development"` or `"test"` (and neither is `"production"`). Unset environments and edge runtimes without `process` always sanitize 5xx messages so internal details are never leaked.

## Unhandled errors

If a handler throws something that is not an `HttpError` or `ValidationError` (a plain `Error`, or a thrown non-Error value), CelsianJS responds with status `500` and code `INTERNAL_SERVER_ERROR`, or the error's own `code` property when it has one: `CACHE_ERROR` from `@celsian/cache` (for example an empty session id), or a Node system error code such as `ECONNREFUSED`. Map those in `setErrorHandler` if clients should not see them. Unless `exposesErrorDetails()` is true (`development` or `test` without `production`), the message is `"Internal Server Error"` and stack traces are omitted; when `exposesErrorDetails()` is true, the real message and stack are included to aid debugging.

A thrown error that is answered with a `5xx` is always recorded on the server. With a logger (`createApp({ logger: true })`) it goes through the request log as `request error`. Without one, CelsianJS writes it to `console.error` with the method, path and full error, so a production `500` is never left without a trace. `4xx` errors are not written to `console.error`, and neither is a `5xx` response your handler returns itself (for example `reply.internalServerError()`). If your own `setErrorHandler` or `onError` hook returns the response, logging it is up to you.

Register a custom handler to map application errors. Return a response to handle the error, or return `undefined` to let `onError` hooks and the default handler process it.

```typescript
app.setErrorHandler((error, _req, reply) => {
  if (error.message.includes('UNIQUE constraint')) {
    return reply.conflict('Resource already exists');
  }
  return undefined;
});
```
