#!/usr/bin/env node
// scripts/docs-snapshot.mjs -- Freeze outgoing minor docs line on minor/major bumps
// or refresh latestExact on patch bumps, keep site/vercel.json redirects in sync,
// and rebuild site/dist/.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSite } from "../site/build.mjs";

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

export function parseMinor(version) {
  const match = SEMVER_RE.exec(String(version).trim());
  if (!match) {
    throw new Error(`Invalid semver version: ${JSON.stringify(version)}`);
  }
  return `${match[1]}.${match[2]}`;
}

export function buildVercelConfig(manifest, existing = {}) {
  const redirects = [
    { source: "/v/latest", destination: "/docs/", permanent: false },
    { source: "/v/latest/:path*", destination: "/docs/:path*", permanent: false },
  ];

  for (const ver of manifest.versions) {
    if (ver.status === "latest") {
      redirects.push(
        { source: `/v/${ver.exact}`, destination: "/docs/", permanent: false },
        { source: `/v/${ver.exact}/:path*`, destination: "/docs/:path*", permanent: false },
      );
    } else {
      redirects.push(
        { source: `/v/${ver.exact}`, destination: `/v/${ver.id}/`, permanent: true },
        { source: `/v/${ver.exact}/:path*`, destination: `/v/${ver.id}/:path*`, permanent: true },
      );
    }
  }

  return {
    ...existing,
    buildCommand: existing.buildCommand || "node build.mjs",
    outputDirectory: "dist",
    redirects,
  };
}

function assertGitRefExists(repoRoot, ref) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: repoRoot,
      stdio: "pipe",
    });
  } catch {
    throw new Error(
      `Git tag/ref "${ref}" was not found in ${repoRoot}. ` +
        `Fetch release tags (git fetch --tags) or pass --from-tag <git-ref> so the outgoing minor docs are frozen from the released revision.`,
    );
  }
}

function copyMarkdownSnapshot({ repoRoot, docsDir, targetDir, fromTag }) {
  mkdirSync(targetDir, { recursive: true });
  if (fromTag) {
    const listed = execFileSync("git", ["ls-tree", "--name-only", fromTag, "docs/"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.endsWith(".md"));
    if (listed.length === 0) {
      throw new Error(`No docs/*.md files found at git ref "${fromTag}"`);
    }
    for (const rel of listed) {
      const fileName = rel.replace(/^docs\//, "");
      const content = execFileSync("git", ["show", `${fromTag}:${rel}`], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      writeFileSync(join(targetDir, fileName), content, "utf8");
    }
    return listed.length;
  }

  const files = readdirSync(docsDir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No markdown files found in ${docsDir}`);
  }
  for (const file of files) {
    copyFileSync(join(docsDir, file), join(targetDir, file));
  }
  return files.length;
}

export function snapshotDocs(options = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = options.repoRoot ?? resolve(here, "..");
  const siteDir = options.siteDir ?? join(repoRoot, "site");
  const docsDir = options.docsDir ?? join(repoRoot, "docs");
  const outDir = options.outDir ?? join(siteDir, "dist");
  const pkgPath = options.packageJsonPath ?? join(repoRoot, "packages/celsian/package.json");
  const dryRun = options.dryRun === true;
  const skipBuild = options.noBuild === true;
  const fromTag = options.fromTag;

  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const targetExact = options.version ?? pkg.version;
  const targetMinor = parseMinor(targetExact);
  const released = options.released ?? new Date().toISOString().slice(0, 10);

  const versionsPath = join(siteDir, "versions.json");
  const manifest = JSON.parse(readFileSync(versionsPath, "utf8"));
  const prevMinor = manifest.latest;
  const prevExact = manifest.latestExact;

  let action;
  let frozenFiles = 0;
  let resolvedFromTag;

  if (targetMinor === prevMinor) {
    action = targetExact === prevExact ? "unchanged" : "patch-refresh";
    manifest.latestExact = targetExact;
    for (const ver of manifest.versions) {
      if (ver.id === targetMinor) {
        ver.exact = targetExact;
        ver.tag = `celsian@${targetExact}`;
        ver.status = "latest";
        if (targetExact !== prevExact) {
          ver.released = released;
        }
      }
    }
  } else {
    action = "minor-snapshot";
    const prevEntry = manifest.versions.find((v) => v.id === prevMinor);
    resolvedFromTag = fromTag ?? prevEntry?.tag ?? `celsian@${prevExact}`;
    const archiveDir = join(siteDir, "versions", prevMinor);
    if (!existsSync(archiveDir)) {
      assertGitRefExists(repoRoot, resolvedFromTag);
      if (!dryRun) {
        frozenFiles = copyMarkdownSnapshot({ repoRoot, docsDir, targetDir: archiveDir, fromTag: resolvedFromTag });
      }
    } else {
      frozenFiles = readdirSync(archiveDir).filter((f) => f.endsWith(".md")).length;
    }

    const updatedVersions = manifest.versions
      .filter((v) => v.id !== targetMinor)
      .map((v) => (v.id === prevMinor ? { ...v, status: "archived" } : v));

    manifest.latest = targetMinor;
    manifest.latestExact = targetExact;
    manifest.versions = [
      {
        id: targetMinor,
        exact: targetExact,
        tag: `celsian@${targetExact}`,
        status: "latest",
        released,
      },
      ...updatedVersions,
    ];
  }

  const vercelPath = join(siteDir, "vercel.json");
  const existingVercel = existsSync(vercelPath) ? JSON.parse(readFileSync(vercelPath, "utf8")) : {};
  const nextVercel = buildVercelConfig(manifest, existingVercel);

  if (!dryRun) {
    writeFileSync(versionsPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    writeFileSync(vercelPath, `${JSON.stringify(nextVercel, null, 2)}\n`, "utf8");
    if (!skipBuild) {
      buildSite({ repoRoot, siteDir, docsDir, outDir });
    }
  }

  return {
    action,
    previous: { minor: prevMinor, exact: prevExact },
    current: { minor: targetMinor, exact: targetExact },
    ...(resolvedFromTag ? { fromTag: resolvedFromTag } : {}),
    frozenFiles,
    dryRun,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--no-build") opts.noBuild = true;
    else if (arg === "--version") {
      if (!argv[i + 1]) throw new Error("--version requires a semver value");
      opts.version = argv[++i];
    } else if (arg === "--released") {
      if (!argv[i + 1]) throw new Error("--released requires a YYYY-MM-DD value");
      opts.released = argv[++i];
    } else if (arg === "--from-tag") {
      if (!argv[i + 1]) throw new Error("--from-tag requires a git ref");
      opts.fromTag = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/docs-snapshot.mjs [--version x.y.z] [--released YYYY-MM-DD] [--from-tag git-ref] [--no-build] [--dry-run]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = snapshotDocs(parseCliArgs(process.argv.slice(2)));
  const prefix = result.dryRun ? "[dry-run] " : "";
  if (result.action === "minor-snapshot") {
    console.log(
      `${prefix}Archived v${result.previous.minor} (${result.previous.exact}, ${result.frozenFiles} files) and advanced latest docs to v${result.current.minor} (${result.current.exact}).`,
    );
  } else if (result.action === "patch-refresh") {
    console.log(
      `${prefix}Updated v${result.current.minor} latestExact from ${result.previous.exact} to ${result.current.exact}.`,
    );
  } else {
    console.log(
      `${prefix}Docs version manifest is already current at v${result.current.minor} (${result.current.exact}).`,
    );
  }
}
