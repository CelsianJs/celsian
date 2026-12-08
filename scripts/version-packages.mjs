#!/usr/bin/env node
// scripts/version-packages.mjs -- Run `changeset version` without 0.x peer-range
// major escalation, or verify the planned release in `--check` mode without
// mutating the working tree.
//
// Why this exists:
// Plugins and adapters declare `"@celsian/core": "workspace:^"` in
// peerDependencies so published tarballs require `^0.8.0` (matching the new
// minor line). While `@celsian/core` is on 0.x (`0.7.0`), semver treats `^0.7.0`
// as `>=0.7.0 <0.8.0`. When a minor changeset bumps `@celsian/core` to `0.8.0`,
// Changesets sees `0.8.0` as out of range of `^0.7.0` and escalates every peer
// dependent (and therefore the entire fixed release group) to a 1.0.0 major bump.
//
// Temporarily widening `"@celsian/core": "workspace:^"` peerDependencies to
// `"workspace:>=<currentCoreVersion> <1.0.0"` during `changeset version` lets
// Changesets plan the intended 0.x minor bump, after which we restore
// `"workspace:^"` and refresh `pnpm-lock.yaml`.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = resolve(here, "..");

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function writeJson(filePath, data) {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function tempCorePeerRange(currentCoreVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(currentCoreVersion);
  if (!match) {
    throw new Error(`Invalid @celsian/core version: ${JSON.stringify(currentCoreVersion)}`);
  }
  const major = Number(match[1]);
  const upperMajor = major === 0 ? 1 : major + 1;
  return `workspace:>=${currentCoreVersion} <${upperMajor}.0.0`;
}

/**
 * Find every `packages/*\/package.json` with `"@celsian/core": "workspace:^"` in
 * `peerDependencies`, rewrite it to the temporary range, and return the list of
 * modified package.json paths.
 */
export function rewriteCorePeerRanges(repoRoot) {
  const corePkg = readJson(join(repoRoot, "packages/core/package.json"));
  const range = tempCorePeerRange(corePkg.version);
  const packagesDir = join(repoRoot, "packages");
  const rewritten = [];

  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = join(packagesDir, entry.name, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = readJson(pkgPath);
    if (pkg.peerDependencies?.["@celsian/core"] === "workspace:^") {
      pkg.peerDependencies["@celsian/core"] = range;
      writeJson(pkgPath, pkg);
      rewritten.push(pkgPath);
    }
  }

  return { coreVersion: corePkg.version, tempRange: range, rewritten };
}

/**
 * Restore `"@celsian/core": "workspace:^"` in every previously rewritten
 * package.json, re-reading each file from disk so version bumps applied by
 * `changeset version` are preserved.
 */
export function restoreCorePeerRanges(pkgPaths) {
  for (const pkgPath of pkgPaths) {
    if (!existsSync(pkgPath)) continue;
    const pkg = readJson(pkgPath);
    if (pkg.peerDependencies && Object.hasOwn(pkg.peerDependencies, "@celsian/core")) {
      pkg.peerDependencies["@celsian/core"] = "workspace:^";
      writeJson(pkgPath, pkg);
    }
  }
}

function copyWorkspaceManifests(repoRoot, tempDir) {
  for (const rootFile of ["package.json", "pnpm-workspace.yaml"]) {
    const src = join(repoRoot, rootFile);
    if (existsSync(src)) cpSync(src, join(tempDir, rootFile));
  }
  const changesetSrc = join(repoRoot, ".changeset");
  if (existsSync(changesetSrc)) {
    cpSync(changesetSrc, join(tempDir, ".changeset"), { recursive: true });
  }

  for (const groupDir of ["packages", "examples"]) {
    const absGroup = join(repoRoot, groupDir);
    if (!existsSync(absGroup)) continue;
    for (const entry of readdirSync(absGroup, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgSrc = join(absGroup, entry.name, "package.json");
      if (!existsSync(pkgSrc)) continue;
      const pkgDestDir = join(tempDir, groupDir, entry.name);
      mkdirSync(pkgDestDir, { recursive: true });
      cpSync(pkgSrc, join(pkgDestDir, "package.json"));
    }
  }

  const benchPkg = join(repoRoot, "benchmarks/package.json");
  if (existsSync(benchPkg)) {
    mkdirSync(join(tempDir, "benchmarks"), { recursive: true });
    cpSync(benchPkg, join(tempDir, "benchmarks/package.json"));
  }
}

function changesetBin(repoRoot) {
  const bin = join(repoRoot, "node_modules/.bin/changeset");
  if (!existsSync(bin)) {
    throw new Error(`Changesets CLI binary not found at ${bin}. Run pnpm install first.`);
  }
  return bin;
}

/**
 * Simulate the release plan in a temporary copy (without touching the working
 * tree) using the same peerDependency range rewrite as `versionPackages`, and
 * fail if any public package would be bumped `major`.
 */
export function checkReleasePlan(repoRoot = defaultRepoRoot) {
  const tempDir = mkdtempSync(join(tmpdir(), "celsian-changeset-plan-"));
  try {
    copyWorkspaceManifests(repoRoot, tempDir);
    const { coreVersion, tempRange, rewritten } = rewriteCorePeerRanges(tempDir);

    // `changeset status` queries git against `baseBranch` ("main") even when
    // reading all pending changesets on disk. Initializing a single-commit
    // `main` branch in the temporary copy makes `--check` deterministic in
    // detached-HEAD and shallow CI checkouts without touching the real repo.
    execFileSync("git", ["init", "-b", "main"], { cwd: tempDir, stdio: "pipe" });
    execFileSync("git", ["add", "."], { cwd: tempDir, stdio: "pipe" });
    execFileSync("git", ["-c", "user.name=celsian-check", "-c", "user.email=check@localhost", "commit", "-m", "check"], {
      cwd: tempDir,
      stdio: "pipe",
    });

    const statusFile = join(tempDir, "changeset-status.json");

    execFileSync(changesetBin(repoRoot), ["status", `--output=${statusFile}`], {
      cwd: tempDir,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });

    const status = readJson(statusFile);
    const releases = Array.isArray(status.releases) ? status.releases : [];

    // Identify private packages across all workspace groups so only public releases are checked.
    const privateNames = new Set();
    const manifestDirs = [];
    for (const groupDir of ["packages", "examples"]) {
      const absGroup = join(repoRoot, groupDir);
      if (!existsSync(absGroup)) continue;
      for (const entry of readdirSync(absGroup, { withFileTypes: true })) {
        if (entry.isDirectory()) manifestDirs.push(join(absGroup, entry.name));
      }
    }
    manifestDirs.push(join(repoRoot, "benchmarks"));
    for (const dir of manifestDirs) {
      const pkgPath = join(dir, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = readJson(pkgPath);
      if (pkg.private === true && pkg.name) privateNames.add(pkg.name);
    }

    const publicReleases = releases
      .filter((r) => !privateNames.has(r.name) && r.type !== "none")
      .sort((a, b) => a.name.localeCompare(b.name));
    const majorReleases = publicReleases.filter((r) => r.type === "major");

    return {
      ok: majorReleases.length === 0,
      coreVersion,
      tempRange,
      rewrittenCount: rewritten.length,
      changesetCount: Array.isArray(status.changesets) ? status.changesets.length : 0,
      releases: publicReleases,
      majorReleases,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Version packages with Changesets while preventing 0.x peer-range major
 * escalation, then restore `workspace:^` peerDependencies and refresh the
 * lockfile.
 */
export function versionPackages(repoRoot = defaultRepoRoot) {
  const { coreVersion, tempRange, rewritten } = rewriteCorePeerRanges(repoRoot);
  console.log(
    `[version-packages] Temporarily widened ${rewritten.length} @celsian/core peerDependencies (${coreVersion} -> ${tempRange})`,
  );

  try {
    execFileSync("pnpm", ["exec", "changeset", "version"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
  } finally {
    restoreCorePeerRanges(rewritten);
    console.log(`[version-packages] Restored ${rewritten.length} @celsian/core peerDependencies to "workspace:^"`);
  }

  execFileSync("pnpm", ["install", "--lockfile-only"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--help") || args.has("-h")) {
    console.log("Usage: node scripts/version-packages.mjs [--check]");
    process.exit(0);
  }

  if (args.has("--check")) {
    const result = checkReleasePlan(defaultRepoRoot);
    if (!result.ok) {
      console.error("FAIL: Changesets release plan contains unexpected major (1.0.0) bumps:");
      for (const rel of result.majorReleases) {
        console.error(`  - ${rel.name}: ${rel.oldVersion} -> ${rel.newVersion} (${rel.type})`);
      }
      process.exit(1);
    }

    if (result.releases.length === 0) {
      console.log("OK: No pending public package releases (0 major bumps).");
    } else {
      const summary = result.releases
        .map((r) => `${r.name}: ${r.oldVersion} -> ${r.newVersion} (${r.type})`)
        .join("\n  ");
      console.log(
        `OK: Planned ${result.releases.length} public package release(s) from ${result.changesetCount} changeset(s) with 0 major bumps:\n  ${summary}`,
      );
    }
  } else {
    versionPackages(defaultRepoRoot);
  }
}
