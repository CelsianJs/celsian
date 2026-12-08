// @celsian/core -- the plugin scoping rule, as the code applies it and as the docs state it
//
// llms.txt, the scaffolded AGENTS.md, core's README and the PluginOptions JSDoc
// all said hooks "stay inside" any plugin unless it is registered with
// `{ encapsulate: false }`. The code scopes by prefix only: an unprefixed plugin
// is app-wide, with or without `encapsulate: true`. An agent following the docs
// would put an auth hook in an unprefixed plugin and expect it to stay there.
// And `register(plugin, { prefix, encapsulate: false })` dropped the prefix
// without a word.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import type { PluginFunction, PluginOptions } from "../src/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const plugin: PluginFunction = async (scope) => {
  scope.addHook("onRequest", (_req, reply) => {
    reply.header("x-hook", "1");
  });
  scope.get("/inside", () => ({ ok: true }));
};

async function hookReach(options?: PluginOptions): Promise<{ inside: string | null; outside: string | null }> {
  const app = createApp();
  await app.register(plugin, options);
  app.get("/outside", () => ({ ok: true }));
  const inside = await app.inject({ url: `${options?.prefix ?? ""}/inside` });
  const outside = await app.inject({ url: "/outside" });
  expect(inside.status).toBe(200);
  return { inside: inside.headers.get("x-hook"), outside: outside.headers.get("x-hook") };
}

describe("the rule the code applies", () => {
  it("an unprefixed plugin is app-wide", async () => {
    expect(await hookReach()).toEqual({ inside: "1", outside: "1" });
  });

  it("encapsulate: true without a prefix is still app-wide", async () => {
    expect(await hookReach({ encapsulate: true })).toEqual({ inside: "1", outside: "1" });
  });

  it("encapsulate: false is app-wide", async () => {
    expect(await hookReach({ encapsulate: false })).toEqual({ inside: "1", outside: "1" });
  });

  it("a prefix scopes the plugin", async () => {
    expect(await hookReach({ prefix: "/api" })).toEqual({ inside: "1", outside: null });
  });

  it("prefix with encapsulate: false is refused instead of dropping the prefix", async () => {
    const app = createApp();
    await expect(app.register(plugin, { prefix: "/api", encapsulate: false })).rejects.toThrow(
      /prefix "\/api" cannot be combined with \{ encapsulate: false \}/,
    );
  });
});

describe("every place that states the rule states it the same way", () => {
  const sources = [
    "site/llms.txt",
    "packages/create-celsian/src/templates/agents.ts",
    "packages/core/README.md",
    "packages/core/src/types.ts",
    "docs/plugins.md",
    "docs/hooks.md",
    "README.md",
  ];

  it.each(sources)("%s says only a prefix scopes a plugin", (path) => {
    // Join wrapped lines, JSDoc `*` continuations included.
    const text = readFileSync(join(ROOT, path), "utf8").replace(/\s*\n\s*(\*\s+)?/g, " ");
    expect(text).toMatch(/[Oo]nly a prefix scopes a plugin/);
    expect(text).not.toMatch(/stays? inside(,| it)? unless/);
  });
});
