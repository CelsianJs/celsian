---
"@celsian/schema": patch
---

The TypeBox adapter checks input with `Value.Check` and builds the error list only when the check fails, instead of walking `Value.Errors` on every input. Results, issues and unknown-key stripping are unchanged; valid input is validated faster.
