// @celsian/cli -- verifies the PUBLISHED package surface, not the source tree.
//
// Why this file exists: roughly a quarter of the suite lives outside packages/
// and imports source directly (`../../packages/core/src/app.js`). Those tests
// bypass every `exports` map, every `files` allowlist, and the build itself, so
// none of them can catch the class of bug where the code is fine but the
// package is unpublishable: a missing `exports` subpath, a `dist` file excluded
// from `files`, a broken `types` pointer.
//
// Everything here imports BY PACKAGE NAME, so resolution goes through each
// package.json `exports` map exactly as a consumer's would. It therefore
// requires a build first (CI runs `pnpm build` before `pnpm test`).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Packages whose root entry must be importable by name. */
const ROOT_ENTRIES = [
  "@celsian/core",
  "@celsian/schema",
  "@celsian/rpc",
  "@celsian/jwt",
  "@celsian/cache",
  "@celsian/compress",
  "@celsian/rate-limit",
  "celsian",
] as const;

describe("published package surface", () => {
  it.each(ROOT_ENTRIES)("%s is importable by package name", async (name) => {
    const mod = await import(name);
    expect(Object.keys(mod).length).toBeGreaterThan(0);
  });

  it("@celsian/core resolves through its exports map, not a deep dist path", async () => {
    const core = await import("@celsian/core");
    expect(typeof core.createApp).toBe("function");
    expect(typeof core.serve).toBe("function");
    expect(typeof core.cors).toBe("function");
  });

  it("exports core's cross-package helpers only under ./internal/", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "packages/core/package.json"), "utf8"));
    const subpaths = Object.keys(pkg.exports);
    expect(subpaths).toContain("./internal/node-request");
    expect(subpaths).toContain("./internal/node-http");
    expect(subpaths).toContain("./internal/fetch-representation");
    expect(subpaths).not.toContain("./node-request");
    // The 0.7.0 path stays as an alias of the internal one until the next major.
    expect(pkg.exports["./fetch-representation"]).toEqual(pkg.exports["./internal/fetch-representation"]);
  });

  it("every @celsian/core exports subpath actually resolves", async () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "packages/core/package.json"), "utf8"));
    const subpaths = Object.keys(pkg.exports).filter((k) => k.startsWith("./") && k !== "./package.json");
    expect(subpaths.length).toBeGreaterThan(0);

    for (const subpath of subpaths) {
      const specifier = `@celsian/core${subpath.slice(1)}`;
      const mod = await import(specifier);
      expect(Object.keys(mod).length, `${specifier} resolved but exported nothing`).toBeGreaterThan(0);
    }
  });

  it("declared exports targets exist on disk", () => {
    const packageDirs = ["core", "schema", "rpc", "jwt", "cache", "compress", "rate-limit", "celsian", "cli"];

    for (const dir of packageDirs) {
      const pkgPath = join(repoRoot, "packages", dir, "package.json");
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      const targets = new Set<string>();

      const collect = (value: unknown): void => {
        if (typeof value === "string") {
          if (value.startsWith("./")) targets.add(value);
          return;
        }
        if (value && typeof value === "object") {
          for (const nested of Object.values(value)) collect(nested);
        }
      };
      collect(pkg.exports);
      collect(pkg.main);
      collect(pkg.types);
      collect(pkg.bin);

      for (const target of targets) {
        const abs = join(repoRoot, "packages", dir, target);
        expect(existsSync(abs), `${pkg.name}: declares "${target}" but ${abs} does not exist`).toBe(true);
      }
    }
  });

  it("a real app can be built and served entirely through package-name imports", async () => {
    const { createApp } = await import("@celsian/core");
    const { rateLimit } = await import("@celsian/rate-limit");

    const app = createApp();
    await app.register(rateLimit({ max: 100, window: 60_000, keyGenerator: () => "test" }), {
      encapsulate: false,
    });
    app.get("/health", (_req, reply) => reply.json({ status: "ok" }));

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("plugins and adapters share the app's @celsian/core", () => {
  // A plugin that depends on its own copy of core gets a second copy on
  // version skew, and `instanceof HttpError` in the app's error handler then
  // fails for errors the plugin throws. A peer dependency resolves to the
  // app's copy. The umbrella package and the CLI ship core themselves;
  // adapter-fly and adapter-railway only generate deploy config files and have
  // no runtime dependency on core at all.
  const CONFIG_ONLY_ADAPTERS = new Set(["adapter-fly", "adapter-railway"]);
  const NO_CORE_PEER = new Set([
    "core",
    "celsian",
    "cli",
    "create-celsian",
    "mcp",
    "schema",
    "edge-router",
    ...CONFIG_ONLY_ADAPTERS,
  ]);
  const packages = readdirSync(join(repoRoot, "packages")).filter((name) => !NO_CORE_PEER.has(name));

  it.each(packages)("packages/%s declares @celsian/core as a workspace:^ peer, not a dependency", (name) => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, "packages", name, "package.json"), "utf8"));
    expect(manifest.dependencies?.["@celsian/core"]).toBeUndefined();
    expect(manifest.peerDependencies?.["@celsian/core"]).toBe("workspace:^");
  });

  it.each([...CONFIG_ONLY_ADAPTERS])("packages/%s has no unused @celsian/core runtime or peer dependency", (name) => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, "packages", name, "package.json"), "utf8"));
    expect(manifest.dependencies?.["@celsian/core"]).toBeUndefined();
    expect(manifest.peerDependencies?.["@celsian/core"]).toBeUndefined();
  });

  it("every public package declares prepublishOnly", () => {
    for (const dir of readdirSync(join(repoRoot, "packages"))) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, "packages", dir, "package.json"), "utf8"));
      if (manifest.private) continue;
      expect(manifest.scripts?.prepublishOnly, manifest.name).toBe("tsc -b");
    }
  });
});
