---
"@celsian/core": minor
---

An `onSend` hook that throws now fails the request. The handler's response used to go out anyway, without the headers the hook chain was adding, and nothing was logged with the default `createApp()`. Now the error goes to `setErrorHandler` and `onError` (a 500 by default), and the onSend chain runs once more on the error response; a second throw there is logged with the request id and the error response is sent as it is. The same applies to a 404 or 405 response.
