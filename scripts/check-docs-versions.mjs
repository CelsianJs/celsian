#!/usr/bin/env node
// scripts/check-docs-versions.mjs -- CI and local verifier for release-versioned CelsianJS docs.
//
// Verifies:
//   1. site/versions.json matches packages/celsian/package.json (and packages/core/package.json).
//   2. Archived snapshots exist on disk with markdown docs.
//   3. site/vercel.json has dist output, buildCommand, /v/latest and exact-patch redirects.
//   4. site/build.mjs builds cleanly into site/dist/.
//   5. Zero broken internal links (paths, assets, options, and #fragment anchors) across all pages.
//   6. Canonical tags point to https://celsianjs.com/docs/... on latest, current-minor alias, and archived pages.
//   7. <meta name="robots" content="noindex, follow"> is present on every archived page and absent on latest.
//   8. Outdated-version banner is present on every archived page and absent on latest.
//   9. Accessible version switcher is present on landing and every docs page with all versions.
//  10. Per-version search indexes are valid and strictly scoped to their own version path.
//  11. Generated /llms.txt, /llms-full.txt, and /v/<id>/llms.txt are valid and complete.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSite } from "../site/build.mjs";
import { parseMinor } from "./docs-snapshot.mjs";

const SITE_ORIGIN = "https://celsianjs.com";

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function resolveDistFile(outDir, urlPath) {
  const clean = urlPath.replace(/^\/+/, "");
  if (!clean) {
    const rootIndex = join(outDir, "index.html");
    return existsSync(rootIndex) ? rootIndex : null;
  }
  const direct = join(outDir, clean);
  if (existsSync(direct) && statSync(direct).isFile()) return direct;
  const asIndex = join(outDir, clean, "index.html");
  if (existsSync(asIndex) && statSync(asIndex).isFile()) return asIndex;
  return null;
}

function collectIds(html) {
  const ids = new Set();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    ids.add(match[1]);
  }
  return ids;
}

function collectInternalTargets(html) {
  const targets = [];
  for (const match of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    targets.push(match[1]);
  }
  for (const match of html.matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)) {
    targets.push(match[1]);
  }
  return targets.filter(
    (target) =>
      target &&
      !target.startsWith("http://") &&
      !target.startsWith("https://") &&
      !target.startsWith("mailto:") &&
      !target.startsWith("data:") &&
      !target.startsWith("javascript:"),
  );
}

export function checkDocsVersions(options = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = options.repoRoot ?? resolve(here, "..");
  const siteDir = options.siteDir ?? join(repoRoot, "site");
  const docsDir = options.docsDir ?? join(repoRoot, "docs");
  const outDir = options.outDir ?? join(siteDir, "dist");
  const celsianPkgPath = options.packageJsonPath ?? join(repoRoot, "packages/celsian/package.json");
  const corePkgPath = options.corePackageJsonPath ?? join(repoRoot, "packages/core/package.json");

  const failures = [];
  const assert = (condition, message) => {
    if (!condition) failures.push(message);
  };

  // 1. Validate versions.json against package.json.
  const versionsPath = join(siteDir, "versions.json");
  if (!existsSync(versionsPath)) {
    return { ok: false, failures: [`Missing ${versionsPath}`] };
  }
  const manifest = JSON.parse(readFileSync(versionsPath, "utf8"));
  const celsianVersion = JSON.parse(readFileSync(celsianPkgPath, "utf8")).version;
  assert(
    manifest.latestExact === celsianVersion,
    `site/versions.json latestExact (${manifest.latestExact}) does not match packages/celsian/package.json (${celsianVersion})`,
  );
  if (existsSync(corePkgPath)) {
    const coreVersion = JSON.parse(readFileSync(corePkgPath, "utf8")).version;
    assert(
      manifest.latestExact === coreVersion,
      `site/versions.json latestExact (${manifest.latestExact}) does not match packages/core/package.json (${coreVersion})`,
    );
  }

  let expectedMinor = "";
  try {
    expectedMinor = parseMinor(celsianVersion);
    assert(
      manifest.latest === expectedMinor,
      `site/versions.json latest (${manifest.latest}) does not match minor line (${expectedMinor}) of ${celsianVersion}`,
    );
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }

  const latestEntries = (manifest.versions || []).filter((v) => v.status === "latest");
  assert(latestEntries.length === 1, `site/versions.json must have exactly 1 latest entry (found ${latestEntries.length})`);
  const latestEntry = latestEntries[0];
  if (latestEntry) {
    assert(latestEntry.id === manifest.latest, `latest entry id (${latestEntry.id}) !== manifest.latest (${manifest.latest})`);
    assert(
      latestEntry.exact === manifest.latestExact,
      `latest entry exact (${latestEntry.exact}) !== manifest.latestExact (${manifest.latestExact})`,
    );
  }

  const archivedEntries = (manifest.versions || []).filter((v) => v.status === "archived");
  assert(archivedEntries.length >= 1, "site/versions.json must include at least one archived minor snapshot");
  for (const archived of archivedEntries) {
    const snapDir = join(siteDir, "versions", archived.id);
    assert(existsSync(snapDir), `Archived snapshot directory missing: site/versions/${archived.id}`);
    if (existsSync(snapDir)) {
      const mdFiles = readdirSync(snapDir).filter((f) => f.endsWith(".md"));
      assert(mdFiles.length > 0, `Archived snapshot site/versions/${archived.id} contains no markdown files`);
      assert(mdFiles.includes("README.md"), `Archived snapshot site/versions/${archived.id} is missing README.md`);
    }
  }

  // 2. Validate site/vercel.json redirects and build config.
  const vercelPath = join(siteDir, "vercel.json");
  assert(existsSync(vercelPath), "Missing site/vercel.json");
  if (existsSync(vercelPath)) {
    const vercel = JSON.parse(readFileSync(vercelPath, "utf8"));
    assert(vercel.outputDirectory === "dist", `site/vercel.json outputDirectory must be "dist" (got ${JSON.stringify(vercel.outputDirectory)})`);
    assert(
      typeof vercel.buildCommand === "string" && vercel.buildCommand.trim().length > 0,
      "site/vercel.json buildCommand must be non-empty",
    );
    const redirects = Array.isArray(vercel.redirects) ? vercel.redirects : [];
    const hasRedirect = (src, dest) => redirects.some((r) => r.source === src && r.destination === dest);
    assert(hasRedirect("/v/latest/:path*", "/docs/:path*"), "site/vercel.json missing /v/latest/:path* -> /docs/:path* redirect");
    assert(
      hasRedirect(`/v/${manifest.latestExact}/:path*`, "/docs/:path*"),
      `site/vercel.json missing /v/${manifest.latestExact}/:path* -> /docs/:path* redirect`,
    );
    for (const archived of archivedEntries) {
      assert(
        hasRedirect(`/v/${archived.exact}/:path*`, `/v/${archived.id}/:path*`),
        `site/vercel.json missing /v/${archived.exact}/:path* -> /v/${archived.id}/:path* redirect`,
      );
    }
  }

  // 3. Build site/dist/ fresh.
  buildSite({ repoRoot, siteDir, docsDir, outDir });

  // 4. Inspect every emitted HTML file.
  const allFiles = walkFiles(outDir);
  const htmlFiles = allFiles.filter((f) => f.endsWith(".html")).sort();
  assert(htmlFiles.length > 0, "Build produced no HTML files");

  const htmlContentMap = new Map();
  const idMap = new Map();
  for (const file of htmlFiles) {
    const content = readFileSync(file, "utf8");
    htmlContentMap.set(file, content);
    idMap.set(file, collectIds(content));
  }

  // Verify every markdown page exists in latest /docs, current alias /v/<latest>, and archived /v/<id>.
  const latestMdSlugs = readdirSync(docsDir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => (f === "README.md" ? "index" : f.slice(0, -3)));
  for (const slug of latestMdSlugs) {
    const docsPath = slug === "index" ? "/docs/" : `/docs/${slug}/`;
    const aliasPath = slug === "index" ? `/v/${manifest.latest}/` : `/v/${manifest.latest}/${slug}/`;
    assert(resolveDistFile(outDir, docsPath) !== null, `Missing latest page ${docsPath}`);
    assert(resolveDistFile(outDir, aliasPath) !== null, `Missing current-minor alias page ${aliasPath}`);
  }
  for (const archived of archivedEntries) {
    const snapDir = join(siteDir, "versions", archived.id);
    if (!existsSync(snapDir)) continue;
    for (const f of readdirSync(snapDir).filter((file) => file.endsWith(".md"))) {
      const slug = f === "README.md" ? "index" : f.slice(0, -3);
      const archivedPath = slug === "index" ? `/v/${archived.id}/` : `/v/${archived.id}/${slug}/`;
      assert(resolveDistFile(outDir, archivedPath) !== null, `Missing archived page ${archivedPath}`);
    }
  }

  // 5. Broken link + anchor verification, canonical, robots, banner, switcher checks.
  const latestPrefix = join(outDir, "docs");
  const currentAliasPrefix = join(outDir, "v", manifest.latest);

  for (const file of htmlFiles) {
    const rel = file.slice(outDir.length).replace(/\\/g, "/");
    const html = htmlContentMap.get(file);

    // Internal links & anchors.
    for (const target of collectInternalTargets(html)) {
      const hashIdx = target.indexOf("#");
      const pathPart = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
      const hashPart = hashIdx >= 0 ? target.slice(hashIdx + 1) : "";

      if (!pathPart && hashPart) {
        assert(idMap.get(file).has(hashPart), `Broken same-page anchor "#${hashPart}" in ${rel}`);
        continue;
      }

      if (!pathPart.startsWith("/")) {
        failures.push(`Unrewritten relative internal link "${target}" in ${rel}`);
        continue;
      }

      const resolvedTarget = resolveDistFile(outDir, pathPart);
      if (!resolvedTarget) {
        failures.push(`Broken internal link "${target}" in ${rel}`);
        continue;
      }

      if (hashPart && resolvedTarget.endsWith(".html")) {
        const targetIds = idMap.get(resolvedTarget);
        assert(
          targetIds && targetIds.has(hashPart),
          `Broken fragment anchor "${target}" in ${rel} (id "${hashPart}" not found)`,
        );
      }
    }

    // Version switcher check on every page.
    assert(html.includes("data-version-switcher"), `Missing version switcher on ${rel}`);
    for (const ver of manifest.versions) {
      const expectedLabel = ver.status === "latest" ? `v${ver.id} (Latest)` : `v${ver.id}`;
      assert(html.includes(expectedLabel), `Version switcher on ${rel} is missing option "${expectedLabel}"`);
    }

    // Canonical, robots, and banner assertions by section.
    const canonicalMatch = /<link rel="canonical" href="([^"]+)">/.exec(html);
    assert(canonicalMatch !== null, `Missing canonical link tag on ${rel}`);
    const canonicalHref = canonicalMatch?.[1] ?? "";
    const hasNoindex = /<meta name="robots" content="noindex, follow">/.test(html);
    const hasBanner = html.includes('data-outdated-banner="true"');

    if (rel === "/index.html") {
      assert(canonicalHref === `${SITE_ORIGIN}/`, `Landing page canonical should be ${SITE_ORIGIN}/ (got ${canonicalHref})`);
      assert(!hasNoindex, "Landing page must not have noindex");
    } else if (file.startsWith(latestPrefix)) {
      const expectedSuffix = rel === "/docs/index.html" ? "/docs/" : rel.replace(/\/index\.html$/, "/");
      assert(
        canonicalHref === `${SITE_ORIGIN}${expectedSuffix}`,
        `Latest doc ${rel} canonical mismatch: expected ${SITE_ORIGIN}${expectedSuffix}, got ${canonicalHref}`,
      );
      assert(!hasNoindex, `Latest doc ${rel} must not have noindex`);
      assert(!hasBanner, `Latest doc ${rel} must not show outdated-version banner`);
    } else if (file.startsWith(currentAliasPrefix)) {
      const expectedSuffix =
        rel === `/v/${manifest.latest}/index.html`
          ? "/docs/"
          : rel.replace(`/v/${manifest.latest}/`, "/docs/").replace(/\/index\.html$/, "/");
      assert(
        canonicalHref === `${SITE_ORIGIN}${expectedSuffix}`,
        `Current-minor alias ${rel} canonical must point to ${SITE_ORIGIN}${expectedSuffix} (got ${canonicalHref})`,
      );
      assert(!hasNoindex, `Current-minor alias ${rel} must not have noindex`);
      assert(!hasBanner, `Current-minor alias ${rel} must not show outdated-version banner`);
    } else {
      const matchedArchived = archivedEntries.find((v) => file.startsWith(join(outDir, "v", v.id)));
      if (matchedArchived) {
        assert(
          canonicalHref.startsWith(`${SITE_ORIGIN}/docs/`),
          `Archived doc ${rel} canonical must point to latest /docs/ (got ${canonicalHref})`,
        );
        assert(hasNoindex, `Archived doc ${rel} is missing <meta name="robots" content="noindex, follow">`);
        assert(hasBanner, `Archived doc ${rel} is missing outdated-version banner`);
        assert(
          html.includes(`You are viewing docs for <strong>v${matchedArchived.id}</strong>`) &&
            html.includes(`View the latest release (v${manifest.latestExact})`),
          `Archived doc ${rel} outdated banner text does not name v${matchedArchived.id} and latest v${manifest.latestExact}`,
        );
      }
    }
  }

  // 6. Validate per-version search indexes (strict version scoping).
  const indexSpecs = [
    { path: "/docs/search-index.json", version: manifest.latest, exact: manifest.latestExact, urlPrefix: "/docs/" },
    {
      path: `/v/${manifest.latest}/search-index.json`,
      version: manifest.latest,
      exact: manifest.latestExact,
      urlPrefix: `/v/${manifest.latest}/`,
    },
    ...archivedEntries.map((v) => ({
      path: `/v/${v.id}/search-index.json`,
      version: v.id,
      exact: v.exact,
      urlPrefix: `/v/${v.id}/`,
    })),
  ];

  for (const spec of indexSpecs) {
    const file = resolveDistFile(outDir, spec.path);
    assert(file !== null, `Missing search index ${spec.path}`);
    if (!file) continue;
    const data = JSON.parse(readFileSync(file, "utf8"));
    assert(data.version === spec.version, `${spec.path} version mismatch: expected ${spec.version}, got ${data.version}`);
    assert(data.exact === spec.exact, `${spec.path} exact mismatch: expected ${spec.exact}, got ${data.exact}`);
    assert(Array.isArray(data.entries) && data.entries.length > 0, `${spec.path} has no entries`);
    for (const entry of data.entries || []) {
      assert(
        typeof entry.url === "string" && entry.url.startsWith(spec.urlPrefix),
        `${spec.path} contains cross-version entry URL "${entry.url}" (must start with "${spec.urlPrefix}")`,
      );
      assert(resolveDistFile(outDir, entry.url) !== null, `${spec.path} references missing page "${entry.url}"`);
    }
  }

  // 7. Validate generated llms.txt & llms-full.txt outputs.
  const rootLlmsFile = resolveDistFile(outDir, "/llms.txt");
  const fullLlmsFile = resolveDistFile(outDir, "/llms-full.txt");
  assert(rootLlmsFile !== null, "Missing generated /llms.txt");
  assert(fullLlmsFile !== null, "Missing generated /llms-full.txt");

  if (rootLlmsFile) {
    const rootLlms = readFileSync(rootLlmsFile, "utf8");
    assert(rootLlms.startsWith("# CelsianJS\n\n> "), "Generated /llms.txt must start with '# CelsianJS\\n\\n> '");
    assert(rootLlms.includes(`v${manifest.latestExact}`), `Generated /llms.txt must mention v${manifest.latestExact}`);
    assert(rootLlms.includes(`${SITE_ORIGIN}/docs/`), "Generated /llms.txt must link to canonical /docs/");
    assert(rootLlms.includes(`${SITE_ORIGIN}/llms-full.txt`), "Generated /llms.txt must link to /llms-full.txt");
    for (const archived of archivedEntries) {
      assert(
        rootLlms.includes(`${SITE_ORIGIN}/v/${archived.id}/llms.txt`),
        `Generated /llms.txt must list archived feed ${SITE_ORIGIN}/v/${archived.id}/llms.txt`,
      );
    }
  }

  if (fullLlmsFile) {
    const fullLlms = readFileSync(fullLlmsFile, "utf8");
    assert(fullLlms.includes(`v${manifest.latestExact}`), `Generated /llms-full.txt must mention v${manifest.latestExact}`);
    for (const f of readdirSync(docsDir).filter((file) => file.endsWith(".md"))) {
      assert(fullLlms.includes(`source: docs/${f}`), `Generated /llms-full.txt is missing docs/${f}`);
    }
  }

  for (const archived of archivedEntries) {
    const archivedLlmsFile = resolveDistFile(outDir, `/v/${archived.id}/llms.txt`);
    assert(archivedLlmsFile !== null, `Missing archived /v/${archived.id}/llms.txt`);
    if (archivedLlmsFile) {
      const text = readFileSync(archivedLlmsFile, "utf8");
      assert(text.includes(`v${archived.exact}`), `/v/${archived.id}/llms.txt must mention v${archived.exact}`);
      assert(
        text.includes(`${SITE_ORIGIN}/llms.txt`),
        `/v/${archived.id}/llms.txt must link to latest ${SITE_ORIGIN}/llms.txt`,
      );
      assert(
        text.includes(`${SITE_ORIGIN}/v/${archived.id}/`),
        `/v/${archived.id}/llms.txt must link to archived /v/${archived.id}/ pages`,
      );
    }
  }

  return {
    ok: failures.length === 0,
    failures,
    stats: {
      latest: manifest.latest,
      latestExact: manifest.latestExact,
      versions: manifest.versions.map((v) => `${v.id} (${v.exact}, ${v.status})`),
      htmlPagesChecked: htmlFiles.length,
      searchIndexesChecked: indexSpecs.length,
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkDocsVersions();
  if (!result.ok) {
    console.error(`Docs version verification failed (${result.failures.length} issue(s)):`);
    for (const failure of result.failures) {
      console.error(`  - ${failure}`);
    }
    process.exit(1);
  }
  console.log(
    `OK: Versioned docs check passed (${result.stats.htmlPagesChecked} HTML pages, ${result.stats.searchIndexesChecked} search indexes, versions: ${result.stats.versions.join("; ")}).`,
  );
}
