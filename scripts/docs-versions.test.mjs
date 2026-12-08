// scripts/docs-versions.test.mjs -- Verify versioned docs build, snapshot automation, and checker.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildSite } from "../site/build.mjs";
import { checkDocsVersions } from "./check-docs-versions.mjs";
import { snapshotDocs } from "./docs-snapshot.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

function createFixtureWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "celsian-docs-versions-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "packages/celsian"), { recursive: true });
  mkdirSync(join(dir, "packages/core"), { recursive: true });
  cpSync(join(root, "docs"), join(dir, "docs"), { recursive: true });
  mkdirSync(join(dir, "site"), { recursive: true });
  cpSync(join(root, "site/index.html"), join(dir, "site/index.html"));
  cpSync(join(root, "site/versions.json"), join(dir, "site/versions.json"));
  cpSync(join(root, "site/vercel.json"), join(dir, "site/vercel.json"));
  cpSync(join(root, "site/versions"), join(dir, "site/versions"), { recursive: true });
  if (existsSync(join(root, "site/og.png"))) {
    cpSync(join(root, "site/og.png"), join(dir, "site/og.png"));
  }
  cpSync(join(root, "packages/celsian/package.json"), join(dir, "packages/celsian/package.json"));
  cpSync(join(root, "packages/core/package.json"), join(dir, "packages/core/package.json"));
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("versioned docs site and snapshot automation", () => {
  it("passes checkDocsVersions against the real repository checkout", () => {
    const outDir = mkdtempSync(join(tmpdir(), "celsian-docs-dist-"));
    tempDirs.push(outDir);
    const result = checkDocsVersions({ repoRoot: root, outDir });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stats.latest).toBe("0.7");
    expect(result.stats.latestExact).toBe("0.7.0");
  });

  it("refreshes latestExact and vercel redirects in place on a patch bump", () => {
    const dir = createFixtureWorkspace();
    for (const pkgRel of ["packages/celsian/package.json", "packages/core/package.json"]) {
      const p = join(dir, pkgRel);
      const data = JSON.parse(readFileSync(p, "utf8"));
      data.version = "0.7.1";
      writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }

    const snap = snapshotDocs({ repoRoot: dir, released: "2026-12-10" });
    expect(snap.action).toBe("patch-refresh");
    expect(snap.current).toEqual({ minor: "0.7", exact: "0.7.1" });

    const manifest = JSON.parse(readFileSync(join(dir, "site/versions.json"), "utf8"));
    expect(manifest.latest).toBe("0.7");
    expect(manifest.latestExact).toBe("0.7.1");
    expect(manifest.versions).toHaveLength(2);

    const check = checkDocsVersions({ repoRoot: dir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("freezes the outgoing minor line into site/versions/0.7/ on a minor bump", () => {
    const dir = createFixtureWorkspace();
    for (const pkgRel of ["packages/celsian/package.json", "packages/core/package.json"]) {
      const p = join(dir, pkgRel);
      const data = JSON.parse(readFileSync(p, "utf8"));
      data.version = "0.8.0";
      writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }

    const snap = snapshotDocs({ repoRoot: dir, released: "2026-12-20" });
    expect(snap.action).toBe("minor-snapshot");
    expect(snap.frozenFiles).toBeGreaterThanOrEqual(10);
    expect(existsSync(join(dir, "site/versions/0.7/README.md"))).toBe(true);
    expect(existsSync(join(dir, "site/versions/0.7/hooks.md"))).toBe(true);

    const manifest = JSON.parse(readFileSync(join(dir, "site/versions.json"), "utf8"));
    expect(manifest.latest).toBe("0.8");
    expect(manifest.latestExact).toBe("0.8.0");
    expect(manifest.versions.map((v) => `${v.id}:${v.status}`)).toEqual([
      "0.8:latest",
      "0.7:archived",
      "0.6:archived",
    ]);

    const check = checkDocsVersions({ repoRoot: dir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("falls back to version root in the switcher when a slug exists only in latest", () => {
    const dir = createFixtureWorkspace();
    writeFileSync(join(dir, "docs/new-guide.md"), "# New Guide\n\nIntroduced in 0.7.\n", "utf8");
    const outDir = join(dir, "site/dist");
    buildSite({ repoRoot: dir, outDir });

    const html = readFileSync(join(outDir, "docs/new-guide/index.html"), "utf8");
    expect(html).toContain('<option value="/docs/new-guide/" selected>v0.7 (Latest)</option>');
    expect(html).toContain('<option value="/v/0.6/">v0.6</option>');

    const check = checkDocsVersions({ repoRoot: dir, outDir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });
});
