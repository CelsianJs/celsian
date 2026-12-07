---
"@celsian/core": minor
"create-celsian": patch
---

`register(plugin, { prefix, encapsulate: false })` now throws instead of silently registering the plugin's routes without the prefix. Drop `encapsulate: false` to mount the plugin under the prefix, or drop `prefix` to make it app-wide. The plugin scoping rule is now stated the same way in llms.txt, the scaffolded AGENTS.md, the READMEs, docs/plugins.md, docs/hooks.md and the `PluginOptions` JSDoc: only a prefix scopes a plugin, and an unprefixed plugin is app-wide with or without `encapsulate: true`.
