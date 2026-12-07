---
"@celsian/cli": minor
---

`celsian dev -h` prints help, like `-h` on every other command. The short form of `--host` is now `-H`.

Behaviour change: `celsian dev -h 0.0.0.0` used to set the host. Use `-H 0.0.0.0` or `--host 0.0.0.0`.
