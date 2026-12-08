---
"create-celsian": patch
---

Newly generated full, basic, rest-api and rpc-api Node projects run `npm start` with host-provided settings. The default is production error handling and a `0.0.0.0` listener. Set `HOST` to override the address. The full Docker image uses the same startup command. The full starter requires deployment settings unless the host explicitly selects development.

For local development, `npm run dev` loads the generated `.env`, which sets `NODE_ENV=development` in all four templates. Existing projects must update their own startup scripts and configuration to adopt these changes.
