---
"create-celsian": patch
"@celsian/cli": patch
---

Fix scaffolding instructions for current and nested directories. Both create commands now skip the `cd` step when scaffolding into `.` and show the full relative destination for nested projects.

The full starter now refuses short or placeholder JWT signing secrets in production. Unknown template names are rejected before creating project files.

The Docker and Fly deployment instructions now use production settings and configure rate limiting for the documented proxy topology.
