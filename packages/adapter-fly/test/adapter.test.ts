// @celsian/adapter-fly -- Adapter tests

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "@celsian/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlyAdapterOptions } from "../src/index.js";
import { flyAdapter } from "../src/index.js";

const TMP_DIR = join(import.meta.dirname, ".tmp-fly-test");

describe("flyAdapter", () => {
  it("returns an adapter with name 'fly'", () => {
    const adapter = flyAdapter();
    expect(adapter.name).toBe("fly");
    expect(typeof adapter.buildEnd).toBe("function");
  });

  it("accepts custom options", () => {
    const opts: FlyAdapterOptions = {
      appName: "my-app",
      primaryRegion: "lhr",
      regions: ["nrt"],
      memoryMb: 512,
    };
    const adapter = flyAdapter(opts);
    expect(adapter.name).toBe("fly");
  });

  describe("buildEnd", () => {
    beforeEach(() => {
      rmSync(TMP_DIR, { recursive: true, force: true });
      mkdirSync(TMP_DIR, { recursive: true });
    });

    afterEach(() => {
      rmSync(TMP_DIR, { recursive: true, force: true });
    });

    it("generates fly.toml, Dockerfile, and .dockerignore", async () => {
      const adapter = flyAdapter({ appName: "test-app" });
      await adapter.buildEnd({
        serverEntry: "dist/server/entry.js",
        clientDir: "dist/client",
        staticDir: "dist/static",
        outDir: TMP_DIR,
      });

      expect(existsSync(join(TMP_DIR, "fly.toml"))).toBe(true);
      expect(existsSync(join(TMP_DIR, "Dockerfile"))).toBe(true);
      expect(existsSync(join(TMP_DIR, ".dockerignore"))).toBe(true);

      const flyToml = readFileSync(join(TMP_DIR, "fly.toml"), "utf8");
      expect(flyToml).toContain("app = 'test-app'");
      expect(flyToml).toContain("primary_region = 'iad'");
    });

    it("checks the path app.health() serves, on a supported Node LTS image", async () => {
      await flyAdapter({ appName: "test-app" }).buildEnd({
        serverEntry: "dist/server/entry.js",
        clientDir: "dist/client",
        staticDir: "dist/static",
        outDir: TMP_DIR,
      });

      const checkPath = /path = '([^']+)'/.exec(readFileSync(join(TMP_DIR, "fly.toml"), "utf8"))?.[1];
      const app = createApp({ logger: false });
      app.health();
      expect(checkPath).toBe("/health");
      expect((await app.inject({ url: checkPath ?? "" })).status).toBe(200);

      // Node 20 reached end of life on 2026-04-30.
      expect(readFileSync(join(TMP_DIR, "Dockerfile"), "utf8")).toContain("FROM node:24-alpine AS base");
    });

    it("honors custom serverEntry and copies its output directory", async () => {
      await flyAdapter({ appName: "custom-app", healthCheckPath: "/ready", primaryRegion: "lhr" }).buildEnd({
        serverEntry: "dist/index.js",
        clientDir: "dist/client",
        staticDir: "public",
        outDir: TMP_DIR,
      });

      const dockerfile = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      const flyToml = readFileSync(join(TMP_DIR, "fly.toml"), "utf8");
      expect(dockerfile).toContain('CMD ["node", "dist/index.js"]');
      expect(dockerfile).toContain("COPY --chown=celsian:celsian dist/ ./dist/");
      expect(dockerfile).toContain("USER celsian");
      expect(flyToml).toContain("path = '/ready'");
      expect(flyToml).toContain("primary_region = 'lhr'");

      await flyAdapter().buildEnd({
        serverEntry: "./build/server.mjs",
        clientDir: "build/client",
        staticDir: "public",
        outDir: TMP_DIR,
      });
      const customDocker = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      expect(customDocker).toContain('CMD ["node", "build/server.mjs"]');
      expect(customDocker).toContain("COPY --chown=celsian:celsian package.json ./");
      expect(customDocker).toContain("COPY --chown=celsian:celsian build/ ./build/");

      // Root-level entry file (no directory prefix) must copy the file directly + package.json
      await flyAdapter().buildEnd({
        serverEntry: "server.js",
        clientDir: "dist/client",
        staticDir: "public",
        outDir: TMP_DIR,
      });
      const rootDocker = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      expect(rootDocker).toContain('CMD ["node", "server.js"]');
      expect(rootDocker).toContain("COPY --chown=celsian:celsian package.json ./");
      expect(rootDocker).toContain("COPY --chown=celsian:celsian server.js ./server.js");
    });

    it("rejects unsafe characters in appName, primaryRegion, healthCheckPath, nodeVersion, and serverEntry", async () => {
      expect(() => flyAdapter({ appName: "bad'\n[env]" })).toThrow(/Invalid appName/);
      expect(() => flyAdapter({ primaryRegion: "iad'\n" })).toThrow(/Invalid primaryRegion/);
      expect(() => flyAdapter({ healthCheckPath: "/health'\n" })).toThrow(/Invalid healthCheckPath/);
      expect(() => flyAdapter({ nodeVersion: "24\nRUN evil" })).toThrow(/Invalid nodeVersion/);
      await expect(
        flyAdapter().buildEnd({
          serverEntry: "../escape.js",
          clientDir: "dist/client",
          staticDir: "public",
          outDir: TMP_DIR,
        }),
      ).rejects.toThrow(/Invalid serverEntry/);
    });
  });
});
