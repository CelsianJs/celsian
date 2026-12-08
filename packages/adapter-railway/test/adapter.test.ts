// @celsian/adapter-railway -- Adapter tests

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "@celsian/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RailwayAdapterOptions } from "../src/index.js";
import { railwayAdapter } from "../src/index.js";

const TMP_DIR = join(import.meta.dirname, ".tmp-railway-test");

describe("railwayAdapter", () => {
  it("returns an adapter with name 'railway'", () => {
    const adapter = railwayAdapter();
    expect(adapter.name).toBe("railway");
    expect(typeof adapter.buildEnd).toBe("function");
  });

  it("accepts custom options", () => {
    const opts: RailwayAdapterOptions = {
      healthCheckPath: "/health",
      dockerfile: true,
    };
    const adapter = railwayAdapter(opts);
    expect(adapter.name).toBe("railway");
  });

  describe("buildEnd", () => {
    beforeEach(() => {
      rmSync(TMP_DIR, { recursive: true, force: true });
      mkdirSync(TMP_DIR, { recursive: true });
    });

    afterEach(() => {
      rmSync(TMP_DIR, { recursive: true, force: true });
    });

    it("generates Procfile, railway.json, and .env.example", async () => {
      const adapter = railwayAdapter();
      await adapter.buildEnd({
        serverEntry: "dist/server/entry.js",
        clientDir: "dist/client",
        staticDir: "dist/static",
        outDir: TMP_DIR,
      });

      expect(existsSync(join(TMP_DIR, "Procfile"))).toBe(true);
      expect(existsSync(join(TMP_DIR, "railway.json"))).toBe(true);
      expect(existsSync(join(TMP_DIR, ".env.example"))).toBe(true);

      const railwayJson = JSON.parse(readFileSync(join(TMP_DIR, "railway.json"), "utf8"));
      expect(railwayJson.deploy.startCommand).toBe("node dist/server/entry.js");
      expect(railwayJson.deploy.healthcheckPath).toBe("/health");
      expect(railwayJson.build.nixpacksPlan.phases.setup.nixPkgs).toEqual(["nodejs_24"]);

      // The default is the route app.health() serves.
      const app = createApp({ logger: false });
      app.health();
      expect((await app.inject({ url: railwayJson.deploy.healthcheckPath })).status).toBe(200);
    });

    it("puts the configured health path and a supported Node LTS in the Dockerfile", async () => {
      await railwayAdapter({ dockerfile: true, healthCheckPath: "/ready" }).buildEnd({
        serverEntry: "dist/server/entry.js",
        clientDir: "dist/client",
        staticDir: "dist/static",
        outDir: TMP_DIR,
      });

      const dockerfile = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      expect(dockerfile).toContain("FROM node:24-alpine AS base");
      expect(dockerfile).toContain("CMD wget -qO- http://localhost:3000/ready || exit 1");
      expect(dockerfile).toContain("USER celsian");
      expect(dockerfile).toContain("--chown=celsian:celsian");
      expect(dockerfile).not.toContain("--production");
    });

    it("honors custom serverEntry across Procfile, railway.json, and Dockerfile", async () => {
      await railwayAdapter({ dockerfile: true, healthCheckPath: "/healthz" }).buildEnd({
        serverEntry: "dist/index.js",
        clientDir: "dist/client",
        staticDir: "public",
        outDir: TMP_DIR,
      });

      expect(readFileSync(join(TMP_DIR, "Procfile"), "utf8")).toBe("web: node dist/index.js\n");
      const railwayJson = JSON.parse(readFileSync(join(TMP_DIR, "railway.json"), "utf8"));
      expect(railwayJson.deploy.startCommand).toBe("node dist/index.js");
      expect(railwayJson.deploy.healthcheckPath).toBe("/healthz");

      const dockerfile = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      expect(dockerfile).toContain('CMD ["node", "dist/index.js"]');
      expect(dockerfile).toContain("COPY --chown=celsian:celsian package.json ./");
      expect(dockerfile).toContain("COPY --chown=celsian:celsian dist/ ./dist/");
      expect(dockerfile).toContain("CMD wget -qO- http://localhost:3000/healthz || exit 1");
      expect(dockerfile).toContain("USER celsian");

      // Root-level entry file copies the file directly alongside package.json
      await railwayAdapter({ dockerfile: true }).buildEnd({
        serverEntry: "server.js",
        clientDir: "dist/client",
        staticDir: "public",
        outDir: TMP_DIR,
      });
      const rootDockerfile = readFileSync(join(TMP_DIR, "Dockerfile"), "utf8");
      expect(rootDockerfile).toContain('CMD ["node", "server.js"]');
      expect(rootDockerfile).toContain("COPY --chown=celsian:celsian package.json ./");
      expect(rootDockerfile).toContain("COPY --chown=celsian:celsian server.js ./server.js");
    });

    it("rejects unsafe characters in nodeVersion, healthCheckPath, and serverEntry", async () => {
      expect(() => railwayAdapter({ nodeVersion: "24\nRUN bad" })).toThrow(/Invalid nodeVersion/);
      expect(() => railwayAdapter({ healthCheckPath: "/health; rm -rf /" })).toThrow(/Invalid healthCheckPath/);
      await expect(
        railwayAdapter({ dockerfile: true }).buildEnd({
          serverEntry: "dist/index.js; evil",
          clientDir: "dist/client",
          staticDir: "public",
          outDir: TMP_DIR,
        }),
      ).rejects.toThrow(/Invalid serverEntry/);
    });
  });
});
