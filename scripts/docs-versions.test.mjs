// scripts/docs-versions.test.mjs -- Verify versioned docs build, snapshot automation, and checker.

import { execFileSync } from "node:child_process";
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

const repoManifest = JSON.parse(readFileSync(join(root, "site/versions.json"), "utf8"));
const currentExact = JSON.parse(readFileSync(join(root, "packages/celsian/package.json"), "utf8")).version;
const [curMajor, curMinor, curPatch] = currentExact.split(".").map(Number);
const currentMinor = `${curMajor}.${curMinor}`;
const currentTag = `celsian@${currentExact}`;
const nextPatchExact = `${curMajor}.${curMinor}.${curPatch + 1}`;
const nextMinor = `${curMajor}.${curMinor + 1}`;
const nextMinorExact = `${curMajor}.${curMinor + 1}.0`;
const archivedIds = repoManifest.versions.filter((v) => v.status === "archived").map((v) => v.id);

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
    expect(result.stats.latest).toBe(currentMinor);
    expect(result.stats.latestExact).toBe(currentExact);
  });

  it("refreshes latestExact and vercel redirects in place on a patch bump", () => {
    const dir = createFixtureWorkspace();
    for (const pkgRel of ["packages/celsian/package.json", "packages/core/package.json"]) {
      const p = join(dir, pkgRel);
      const data = JSON.parse(readFileSync(p, "utf8"));
      data.version = nextPatchExact;
      writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }

    const snap = snapshotDocs({ repoRoot: dir, released: "2026-12-10" });
    expect(snap.action).toBe("patch-refresh");
    expect(snap.current).toEqual({ minor: currentMinor, exact: nextPatchExact });

    const manifest = JSON.parse(readFileSync(join(dir, "site/versions.json"), "utf8"));
    expect(manifest.latest).toBe(currentMinor);
    expect(manifest.latestExact).toBe(nextPatchExact);
    expect(manifest.versions).toHaveLength(repoManifest.versions.length);

    const check = checkDocsVersions({ repoRoot: dir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("freezes the outgoing minor line from its git tag in site/versions.json on a minor bump", () => {
    const dir = createFixtureWorkspace();
    const readmePath = join(dir, "docs/README.md");
    const originalReadme = readFileSync(readmePath, "utf8");

    // Initialize a git repository and tag the released docs before editing for the next minor.
    execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
    execFileSync("git", ["add", "."], { cwd: dir, stdio: "pipe" });
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", `release ${currentExact}`],
      { cwd: dir, stdio: "pipe" },
    );
    execFileSync("git", ["tag", currentTag], { cwd: dir, stdio: "pipe" });

    // Simulate working-tree docs changes made for the next minor that must NOT leak into the archive.
    writeFileSync(readmePath, `${originalReadme}\n\n<!-- next-minor-only-marker -->\n`, "utf8");

    for (const pkgRel of ["packages/celsian/package.json", "packages/core/package.json"]) {
      const p = join(dir, pkgRel);
      const data = JSON.parse(readFileSync(p, "utf8"));
      data.version = nextMinorExact;
      writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }

    const snap = snapshotDocs({ repoRoot: dir, released: "2026-12-20" });
    expect(snap.action).toBe("minor-snapshot");
    expect(snap.fromTag).toBe(currentTag);
    expect(snap.frozenFiles).toBeGreaterThanOrEqual(10);
    expect(existsSync(join(dir, `site/versions/${currentMinor}/README.md`))).toBe(true);
    expect(existsSync(join(dir, `site/versions/${currentMinor}/hooks.md`))).toBe(true);
    expect(readFileSync(join(dir, `site/versions/${currentMinor}/README.md`), "utf8")).not.toContain(
      "next-minor-only-marker",
    );

    const manifest = JSON.parse(readFileSync(join(dir, "site/versions.json"), "utf8"));
    expect(manifest.latest).toBe(nextMinor);
    expect(manifest.latestExact).toBe(nextMinorExact);
    expect(manifest.versions.map((v) => `${v.id}:${v.status}`)).toEqual([
      `${nextMinor}:latest`,
      `${currentMinor}:archived`,
      ...archivedIds.map((id) => `${id}:archived`),
    ]);

    const check = checkDocsVersions({ repoRoot: dir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("throws on a minor bump when the outgoing release git tag is missing", () => {
    const dir = createFixtureWorkspace();
    execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
    for (const pkgRel of ["packages/celsian/package.json", "packages/core/package.json"]) {
      const p = join(dir, pkgRel);
      const data = JSON.parse(readFileSync(p, "utf8"));
      data.version = nextMinorExact;
      writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    }

    const escapedTag = currentTag.replaceAll(".", "\\.");
    expect(() => snapshotDocs({ repoRoot: dir, released: "2026-12-20" })).toThrow(new RegExp(escapedTag));
    expect(() => snapshotDocs({ repoRoot: dir, released: "2026-12-20", dryRun: true })).toThrow(new RegExp(escapedTag));
  });

  it("falls back to version root in the switcher when a slug exists only in latest", () => {
    const dir = createFixtureWorkspace();
    writeFileSync(join(dir, "docs/new-guide.md"), "# New Guide\n\nIntroduced in latest.\n", "utf8");
    const outDir = join(dir, "site/dist");
    buildSite({ repoRoot: dir, outDir });

    const html = readFileSync(join(outDir, "docs/new-guide/index.html"), "utf8");
    expect(html).toContain(`<option value="/docs/new-guide/" selected>v${currentMinor} (Latest)</option>`);
    for (const id of archivedIds) {
      expect(html).toContain(`<option value="/v/${id}/">v${id}</option>`);
    }

    const check = checkDocsVersions({ repoRoot: dir, outDir });
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });
});
