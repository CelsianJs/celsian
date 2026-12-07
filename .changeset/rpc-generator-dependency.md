---
"@celsian/cli": patch
---

Check for an installed RPC dependency before generating an RPC route. If it is missing, the CLI prints setup instructions using the project's installed Celsian core version when available and exits before writing a file.
