#!/usr/bin/env node
// site/build.mjs -- Zero-dependency static site builder for release-versioned CelsianJS docs.
//
// Emits into site/dist/:
//   /index.html                    Landing page (with version switcher + /docs/ links)
//   /og.png, /versions.json        Static assets
//   /assets/docs.{css,js}          Docs styles, version switcher, copy button, per-version search UI
//   /docs/...                      Canonical newest release docs (default, indexed)
//   /docs/search-index.json        Newest release client search index
//   /v/<latest>/...                Current-minor alias (canonical -> /docs/...)
//   /v/<latest>/search-index.json  Current-minor search index
//   /v/<latest>/llms.txt           Current-minor LLM index
//   /v/<archived>/...              Archived minor snapshots (noindex, outdated banner)
//   /v/<archived>/search-index.json Archived version client search index
//   /v/<archived>/llms.txt         Archived version LLM index
//   /llms.txt, /llms-full.txt      Canonical newest LLM index and full corpus at site root

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_ORIGIN = "https://celsianjs.com";
const GITHUB_REPO = "https://github.com/CelsianJs/celsian";

const FAVICON_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%231c1917'/%3E%3Cpath d='M42 22a14 14 0 1 0 0 20' fill='none' stroke='%23f59e0b' stroke-width='7' stroke-linecap='round'/%3E%3C/svg%3E";

/** Sidebar navigation blueprint. Extra .md files discovered in a version are appended automatically. */
const NAV_SECTIONS = [
  {
    title: "Start Here",
    items: [
      { slug: "index", file: "README.md", fallbackTitle: "Overview" },
      { slug: "quickstart", file: "quickstart.md", fallbackTitle: "Quick Start" },
      { slug: "migration-from-fastify", file: "migration-from-fastify.md", fallbackTitle: "Migrating from Fastify" },
    ],
  },
  {
    title: "Core Concepts",
    items: [
      { slug: "hooks", file: "hooks.md", fallbackTitle: "Hooks Lifecycle" },
      { slug: "plugins", file: "plugins.md", fallbackTitle: "Plugins and Encapsulation" },
      { slug: "errors", file: "errors.md", fallbackTitle: "Error Reference" },
    ],
  },
  {
    title: "Features",
    items: [
      { slug: "sse", file: "sse.md", fallbackTitle: "Server-Sent Events" },
      { slug: "database", file: "database.md", fallbackTitle: "Database Plugin" },
    ],
  },
  {
    title: "Shipping",
    items: [
      { slug: "deployment", file: "deployment.md", fallbackTitle: "Deployment Guide" },
      { slug: "deploy-to-vura", file: "deploy-to-vura.md", fallbackTitle: "Deploy to Vura" },
    ],
  },
];

// ---------------------------------------------------------------------------
// HTML & Markdown utilities
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripInlineMarkdown(text) {
  return String(text)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .trim();
}

export function slugifyHeading(text, seen = new Map()) {
  const plain = stripInlineMarkdown(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  const base = plain || "section";
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);

  const cells = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseTableAlignments(line) {
  return splitTableRow(line.trim()).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
}

function rewriteHref(rawHref, ctx) {
  const href = rawHref.trim();
  if (!href) return href;
  if (
    href.startsWith("http://") ||
    href.startsWith("https://") ||
    href.startsWith("mailto:") ||
    href.startsWith("#") ||
    href.startsWith("/")
  ) {
    return href;
  }

  const hashIndex = href.indexOf("#");
  const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const hashPart = hashIndex >= 0 ? href.slice(hashIndex) : "";

  if (pathPart.startsWith("../")) {
    const repoRel = pathPart.replace(/^(\.\.\/)+/, "");
    const gitRef = ctx.version.status === "latest" ? "main" : ctx.version.tag;
    return `${GITHUB_REPO}/blob/${gitRef}/${repoRel}${hashPart}`;
  }

  const cleanFile = pathPart.replace(/^\.\//, "");
  if (cleanFile === "README.md" || cleanFile === "") {
    return `${ctx.basePath}/${hashPart}`;
  }

  if (cleanFile.endsWith(".md")) {
    const slug = cleanFile.slice(0, -3);
    if (ctx.availableSlugs.has(slug)) {
      return `${ctx.basePath}/${slug}/${hashPart}`;
    }
  }

  return href;
}

function renderInline(text, ctx) {
  const codeTokens = [];
  let tokenized = String(text).replace(/`([^`\n]+)`/g, (_match, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Escape raw HTML in regular text.
  tokenized = escapeHtml(tokenized);

  // Links: [label](url)
  tokenized = tokenized.replace(/\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g, (_match, label, target) => {
    const hrefOnly = target.replace(/\s+"[^"]*"$/, "");
    const rewritten = rewriteHref(hrefOnly, ctx);
    const isExternal = rewritten.startsWith("http://") || rewritten.startsWith("https://");
    const attrs = isExternal ? ` href="${escapeHtml(rewritten)}" target="_blank" rel="noopener noreferrer"` : ` href="${escapeHtml(rewritten)}"`;
    return `<a${attrs}>${label}</a>`;
  });

  // Bold and italic.
  tokenized = tokenized.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  tokenized = tokenized.replace(/(^|[\s(>])\*([^*\n]+)\*(?=[\s.,;:!?<)]|$)/g, "$1<em>$2</em>");

  // Restore inline code spans.
  return tokenized.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx) => codeTokens[Number(idx)] ?? "");
}

function renderCodeBlock(lang, codeLines) {
  const cleanLang = (lang || "").trim().toLowerCase();
  const displayLang = cleanLang || "text";
  const classAttr = cleanLang ? ` class="language-${escapeHtml(cleanLang)}"` : "";
  const body = escapeHtml(codeLines.join("\n"));
  return (
    `<div class="code-block">` +
    `<div class="code-block-header">` +
    `<span class="code-lang">${escapeHtml(displayLang)}</span>` +
    `<button type="button" class="copy-btn" data-copy aria-label="Copy code">Copy</button>` +
    `</div>` +
    `<pre><code${classAttr}>${body}</code></pre>` +
    `</div>`
  );
}

function isBlockStart(lines, index) {
  const line = lines[index];
  if (line === undefined) return true;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^([-*_])\1{2,}$/.test(trimmed)) return true;
  if (/^[-*+]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  if (trimmed.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1])) return true;
  return false;
}

export function renderMarkdown(markdown, ctx) {
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  const seenIds = ctx.seenIds ?? new Map();
  const headings = ctx.headings ?? [];
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block.
    const fenceMatch = /^```(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1].trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(renderCodeBlock(lang, codeLines));
      continue;
    }

    // Headings.
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2];
      const id = slugifyHeading(rawText, seenIds);
      const plainText = stripInlineMarkdown(rawText);
      if (level >= 2 && level <= 3) {
        headings.push({ level, id, text: plainText });
      }
      const anchor =
        level >= 2
          ? ` <a class="heading-anchor" href="#${escapeHtml(id)}" aria-label="Link to ${escapeHtml(plainText)}">#</a>`
          : "";
      out.push(`<h${level} id="${escapeHtml(id)}">${renderInline(rawText, ctx)}${anchor}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule.
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      out.push("<hr>");
      i++;
      continue;
    }

    // Blockquote (supports nested blocks such as lists and multiple paragraphs).
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const inner = renderMarkdown(quoteLines.join("\n"), { ...ctx, seenIds, headings });
      out.push(`<blockquote>${inner.html}</blockquote>`);
      continue;
    }

    // GFM Table.
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes("|")) break;
        rows.push(splitTableRow(rowLine));
        i++;
      }
      const thHtml = headers
        .map((cell, idx) => {
          const style = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
          return `<th${style}>${renderInline(cell, ctx)}</th>`;
        })
        .join("");
      const bodyHtml = rows
        .map((row) => {
          const tdHtml = headers
            .map((_h, idx) => {
              const style = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "";
              return `<td${style}>${renderInline(row[idx] ?? "", ctx)}</td>`;
            })
            .join("");
          return `<tr>${tdHtml}</tr>`;
        })
        .join("");
      out.push(`<div class="table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    // Unordered or ordered list (with indented continuations, nested lists, and fenced code blocks).
    const ulMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      const isOrdered = Boolean(olMatch);
      const tag = isOrdered ? "ol" : "ul";
      const itemRegex = isOrdered ? /^(\s*)\d+\.\s+(.*)$/ : /^(\s*)[-*+]\s+(.*)$/;
      const baseIndent = lines[i].length - lines[i].trimStart().length;
      const items = [];

      while (i < lines.length) {
        const curLine = lines[i];
        const curIndent = curLine.length - curLine.trimStart().length;
        const match = curIndent === baseIndent ? itemRegex.exec(curLine) : null;
        if (!match) break;

        const itemBlocks = [match[2]];
        i++;

        while (i < lines.length) {
          const nextLine = lines[i];
          const nextTrimmed = nextLine.trim();
          if (!nextTrimmed) {
            // Blank line stays inside list item only if followed by indented continuation.
            const peek = lines[i + 1];
            if (peek && peek.trim() && peek.length - peek.trimStart().length > baseIndent) {
              itemBlocks.push("");
              i++;
              continue;
            }
            break;
          }
          const nextIndent = nextLine.length - nextLine.trimStart().length;
          if (nextIndent <= baseIndent) {
            break;
          }
          // Indented fenced code block inside list item.
          const dedented = nextLine.slice(Math.min(nextIndent, baseIndent + 2));
          if (/^```/.test(dedented.trim())) {
            itemBlocks.push(dedented);
            i++;
            while (i < lines.length) {
              const codeLine = lines[i];
              const codeDedented = codeLine.slice(Math.min(codeLine.length - codeLine.trimStart().length, baseIndent + 2));
              itemBlocks.push(codeDedented);
              i++;
              if (/^```\s*$/.test(codeDedented.trim())) break;
            }
            continue;
          }
          itemBlocks.push(dedented);
          i++;
        }

        const itemSource = itemBlocks.join("\n").trim();
        const hasComplexBlocks =
          itemSource.includes("\n\n") ||
          /^```/m.test(itemSource) ||
          /^\s*[-*+]\s+/m.test(itemSource) ||
          /^\s*\d+\.\s+/m.test(itemSource);

        if (hasComplexBlocks) {
          const rendered = renderMarkdown(itemSource, { ...ctx, seenIds, headings });
          items.push(`<li>${rendered.html}</li>`);
        } else {
          items.push(`<li>${renderInline(itemSource.replace(/\n+/g, " "), ctx)}</li>`);
        }
      }

      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    // Regular paragraph.
    const paraLines = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      out.push(`<p>${renderInline(paraLines.join(" "), ctx)}</p>`);
    } else {
      // Defensive advance to prevent any infinite loop on edge syntax.
      out.push(`<p>${renderInline(trimmed, ctx)}</p>`);
      i++;
    }
  }

  return { html: out.join("\n"), headings };
}

function extractTitleAndExcerpt(markdown, fallbackTitle) {
  const lines = String(markdown).replace(/\r\n/g, "\n").split("\n");
  let title = fallbackTitle;
  const excerptLines = [];
  let inCode = false;
  let foundH1 = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!foundH1 && /^#\s+/.test(trimmed)) {
      title = stripInlineMarkdown(trimmed.replace(/^#\s+/, ""));
      foundH1 = true;
      continue;
    }
    if (!foundH1) continue;
    if (!trimmed) {
      if (excerptLines.length > 0) break;
      continue;
    }
    if (/^(?:[#>|]|```)/.test(trimmed) || /^[-*+]\s/.test(trimmed) || /^\d+\.\s/.test(trimmed)) {
      if (excerptLines.length > 0) break;
      continue;
    }
    excerptLines.push(trimmed);
  }

  const excerpt = stripInlineMarkdown(excerptLines.join(" "));
  return { title, excerpt };
}

function stripMarkdownForSearch(markdown) {
  return String(markdown)
    .replace(/\r\n/g, "\n")
    .replace(/```[^\n]*\n/g, " ")
    .replace(/```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_`~]/g, " ")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Document discovery & navigation
// ---------------------------------------------------------------------------

function loadVersionPages(docsSourceDir) {
  const files = readdirSync(docsSourceDir)
    .filter((file) => file.endsWith(".md"))
    .sort();
  const fileSet = new Set(files);
  const used = new Set();
  const sections = [];
  const flatPages = [];

  for (const section of NAV_SECTIONS) {
    const sectionItems = [];
    for (const entry of section.items) {
      if (!fileSet.has(entry.file)) continue;
      used.add(entry.file);
      const raw = readFileSync(join(docsSourceDir, entry.file), "utf8");
      const { title, excerpt } = extractTitleAndExcerpt(raw, entry.fallbackTitle);
      const page = {
        slug: entry.slug,
        file: entry.file,
        title,
        excerpt,
        section: section.title,
        markdown: raw,
      };
      sectionItems.push(page);
      flatPages.push(page);
    }
    if (sectionItems.length > 0) {
      sections.push({ title: section.title, items: sectionItems });
    }
  }

  const extras = [];
  for (const file of files) {
    if (used.has(file)) continue;
    const slug = file === "README.md" ? "index" : file.slice(0, -3);
    const fallbackTitle = slug
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
    const raw = readFileSync(join(docsSourceDir, file), "utf8");
    const { title, excerpt } = extractTitleAndExcerpt(raw, fallbackTitle);
    const page = {
      slug,
      file,
      title,
      excerpt,
      section: "Additional Guides",
      markdown: raw,
    };
    extras.push(page);
    flatPages.push(page);
  }
  if (extras.length > 0) {
    sections.push({ title: "Additional Guides", items: extras });
  }

  return {
    sections,
    pages: flatPages,
    slugs: new Set(flatPages.map((p) => p.slug)),
  };
}

function pageHref(basePath, slug) {
  return slug === "index" ? `${basePath}/` : `${basePath}/${slug}/`;
}

// ---------------------------------------------------------------------------
// Templates: Version Switcher, Docs Shell, Assets
// ---------------------------------------------------------------------------

function renderVersionSwitcher(manifest, currentVersionId, currentSlug, versionSlugsMap, isLanding = false) {
  const options = manifest.versions
    .map((ver) => {
      const slugs = versionSlugsMap.get(ver.id) ?? new Set();
      const targetBase = ver.status === "latest" ? "/docs" : `/v/${ver.id}`;
      let targetUrl;
      if (isLanding) {
        targetUrl = `${targetBase}/`;
      } else if (currentSlug && slugs.has(currentSlug)) {
        targetUrl = pageHref(targetBase, currentSlug);
      } else {
        targetUrl = `${targetBase}/`;
      }
      const selected = ver.id === currentVersionId ? " selected" : "";
      const label = ver.status === "latest" ? `v${ver.id} (Latest)` : `v${ver.id}`;
      return `<option value="${escapeHtml(targetUrl)}"${selected}>${escapeHtml(label)}</option>`;
    })
    .join("");

  return (
    `<div class="version-switcher">` +
    `<label class="sr-only" for="version-select">Documentation version</label>` +
    `<select id="version-select" class="version-select" aria-label="Documentation version" data-version-switcher>` +
    options +
    `</select>` +
    `</div>`
  );
}

function renderDocsPage({
  page,
  renderedHtml,
  headings,
  sections,
  prevPage,
  nextPage,
  version,
  manifest,
  basePath,
  isArchived,
  latestSlugs,
  versionSlugsMap,
}) {
  const canonicalSlug = latestSlugs.has(page.slug) ? page.slug : "index";
  const canonicalPath = pageHref("/docs", canonicalSlug);
  const canonicalUrl = `${SITE_ORIGIN}${canonicalPath}`;
  const pageTitle = page.slug === "index" ? "CelsianJS Documentation" : `${page.title} - CelsianJS Docs`;
  const description = page.excerpt || "CelsianJS documentation for TypeScript backends across every runtime.";
  const searchIndexUrl = `${basePath}/search-index.json`;
  const llmsUrl = isArchived ? `/v/${version.id}/llms.txt` : "/llms.txt";
  const versionSwitcherHtml = renderVersionSwitcher(manifest, version.id, page.slug, versionSlugsMap, false);

  const robotsMeta = isArchived ? '\n  <meta name="robots" content="noindex, follow">' : "";

  const outdatedBanner = isArchived
    ? `<div class="outdated-banner" role="status" data-outdated-banner="true">` +
      `<div class="outdated-banner-inner">` +
      `<span>You are viewing docs for <strong>v${escapeHtml(version.id)}</strong>.</span> ` +
      `<a href="${escapeHtml(canonicalPath)}">View the latest release (v${escapeHtml(manifest.latestExact)}) &rarr;</a>` +
      `</div>` +
      `</div>`
    : "";

  const sidebarHtml = sections
    .map((section) => {
      const itemsHtml = section.items
        .map((item) => {
          const href = pageHref(basePath, item.slug);
          const active = item.slug === page.slug ? ' class="active" aria-current="page"' : "";
          return `<li><a href="${escapeHtml(href)}"${active}>${escapeHtml(item.title)}</a></li>`;
        })
        .join("");
      return `<div class="sidebar-group"><div class="sidebar-heading">${escapeHtml(section.title)}</div><ul>${itemsHtml}</ul></div>`;
    })
    .join("");

  const tocHtml =
    headings.length > 0
      ? `<aside class="toc" aria-label="On this page">` +
        `<div class="toc-title">On this page</div>` +
        `<ul>` +
        headings
          .map(
            (h) =>
              `<li class="toc-l${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`,
          )
          .join("") +
        `</ul>` +
        `</aside>`
      : "";

  const pagerHtml =
    prevPage || nextPage
      ? `<nav class="doc-pager" aria-label="Pagination">` +
        (prevPage
          ? `<a class="pager-link pager-prev" href="${escapeHtml(pageHref(basePath, prevPage.slug))}"><span class="pager-label">&larr; Previous</span><span class="pager-title">${escapeHtml(prevPage.title)}</span></a>`
          : `<span></span>`) +
        (nextPage
          ? `<a class="pager-link pager-next" href="${escapeHtml(pageHref(basePath, nextPage.slug))}"><span class="pager-label">Next &rarr;</span><span class="pager-title">${escapeHtml(nextPage.title)}</span></a>`
          : `<span></span>`) +
        `</nav>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">${robotsMeta}
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="icon" href="${FAVICON_DATA_URI}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="CelsianJS">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:title" content="${escapeHtml(pageTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${SITE_ORIGIN}/og.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/docs.css">
</head>
<body class="docs-body${isArchived ? " has-outdated-banner" : ""}" data-doc-version="${escapeHtml(version.id)}" data-search-index="${escapeHtml(searchIndexUrl)}">
  <header class="docs-header">
    <div class="docs-header-inner">
      <div class="header-left">
        <button type="button" class="sidebar-toggle" aria-label="Toggle navigation menu" aria-expanded="false" data-sidebar-toggle>
          <span aria-hidden="true">&#9776;</span>
        </button>
        <a href="/" class="logo">Celsian<span class="logo-accent">JS</span></a>
        ${versionSwitcherHtml}
      </div>
      <div class="header-right">
        <div class="search-box" role="search">
          <label class="sr-only" for="docs-search-input">Search v${escapeHtml(version.id)} documentation</label>
          <input id="docs-search-input" class="search-input" type="search" placeholder="Search v${escapeHtml(version.id)} docs... (/)" autocomplete="off" spellcheck="false" data-search-input>
          <div class="search-results" hidden role="listbox" aria-label="Search results" data-search-results></div>
        </div>
        <nav class="top-links" aria-label="Primary">
          <a href="${escapeHtml(`${basePath}/`)}">Docs</a>
          <a href="${escapeHtml(llmsUrl)}">llms.txt</a>
          <a href="${GITHUB_REPO}" target="_blank" rel="noopener noreferrer">GitHub</a>
        </nav>
      </div>
    </div>
  </header>
  ${outdatedBanner}
  <div class="docs-layout">
    <aside class="sidebar" aria-label="Documentation sections" data-sidebar>
      <div class="sidebar-version-meta">
        <span>Release <strong>v${escapeHtml(version.exact)}</strong></span>
        <span class="sidebar-date">${escapeHtml(version.released)}</span>
      </div>
      ${sidebarHtml}
    </aside>
    <main class="docs-main">
      <article class="prose">
        ${renderedHtml}
      </article>
      ${pagerHtml}
      <footer class="docs-footer">
        <span>CelsianJS v${escapeHtml(version.exact)} &middot; MIT License</span>
        <div class="docs-footer-links">
          <a href="/">Home</a>
          <a href="${escapeHtml(llmsUrl)}">llms.txt</a>
          <a href="${GITHUB_REPO}/blob/${escapeHtml(version.status === "latest" ? "main" : version.tag)}/docs/${escapeHtml(page.file)}" target="_blank" rel="noopener noreferrer">View source on GitHub</a>
        </div>
      </footer>
    </main>
    ${tocHtml}
  </div>
  <script src="/assets/docs.js" defer></script>
</body>
</html>
`;
}

const DOCS_CSS = `:root {
  --sans: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
  --mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  --text: #1c1917;
  --text-secondary: #57534e;
  --text-muted: #78716c;
  --bg: #fafaf9;
  --bg-alt: #ffffff;
  --bg-dark: #1c1917;
  --accent: #d97706;
  --accent-light: #f59e0b;
  --accent-subtle: #fffbeb;
  --border: #e7e5e4;
  --code-bg: #f5f5f4;
  --header-h: 60px;
  --banner-h: 44px;
}

* { margin: 0; padding: 0; box-sizing: border-box; }
html { font-size: 16px; scroll-behavior: smooth; scroll-padding-top: 84px; }
body.docs-body {
  font-family: var(--sans);
  color: var(--text);
  background: var(--bg);
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}
body.has-outdated-banner { scroll-padding-top: 128px; }

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Header */
.docs-header {
  position: sticky;
  top: 0;
  z-index: 100;
  height: var(--header-h);
  background: rgba(28, 25, 23, 0.97);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.docs-header-inner {
  max-width: 1400px;
  height: 100%;
  margin: 0 auto;
  padding: 0 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.header-left, .header-right {
  display: flex;
  align-items: center;
  gap: 14px;
}

.sidebar-toggle {
  display: none;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #fff;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 16px;
  cursor: pointer;
}

.logo {
  font-weight: 800;
  font-size: 19px;
  text-decoration: none;
  color: #fff;
  letter-spacing: -0.02em;
}
.logo-accent { color: var(--accent-light); }

/* Version Switcher */
.version-switcher {
  display: inline-flex;
  align-items: center;
}

.version-select {
  appearance: none;
  -webkit-appearance: none;
  background: rgba(217, 119, 6, 0.16);
  color: var(--accent-light);
  border: 1px solid rgba(245, 158, 11, 0.42);
  border-radius: 6px;
  padding: 4px 26px 4px 10px;
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1.4;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23f59e0b' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
}

.version-select:hover,
.version-select:focus-visible {
  background-color: rgba(217, 119, 6, 0.28);
  border-color: var(--accent-light);
  outline: 2px solid rgba(245, 158, 11, 0.45);
  outline-offset: 1px;
}

.version-select option {
  background: #1c1917;
  color: #fafaf9;
}

/* Search */
.search-box {
  position: relative;
  width: 240px;
}

.search-input {
  width: 100%;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  padding: 6px 12px;
  color: #fff;
  font-family: var(--sans);
  font-size: 13px;
}

.search-input::placeholder { color: rgba(255, 255, 255, 0.45); }
.search-input:focus {
  outline: none;
  border-color: var(--accent-light);
  background: rgba(255, 255, 255, 0.12);
}

.search-results {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 360px;
  max-height: 400px;
  overflow-y: auto;
  background: var(--bg-alt);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.22);
  z-index: 200;
  padding: 6px;
}

.search-result-item {
  display: block;
  padding: 10px 12px;
  border-radius: 7px;
  text-decoration: none;
  color: var(--text);
}

.search-result-item:hover,
.search-result-item:focus-visible {
  background: var(--accent-subtle);
  outline: none;
}

.search-result-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.search-result-section {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent);
}

.search-result-snippet {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
  line-height: 1.45;
}

.search-empty {
  padding: 12px;
  font-size: 13px;
  color: var(--text-muted);
}

.top-links {
  display: flex;
  align-items: center;
  gap: 20px;
}

.top-links a {
  color: rgba(255, 255, 255, 0.65);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
}

.top-links a:hover { color: #fff; }

/* Outdated Banner */
.outdated-banner {
  position: sticky;
  top: var(--header-h);
  z-index: 90;
  background: #fef3c7;
  border-bottom: 1px solid #f59e0b;
  color: #78350f;
  font-size: 14px;
}

.outdated-banner-inner {
  max-width: 1400px;
  margin: 0 auto;
  padding: 10px 24px;
  text-align: center;
}

.outdated-banner a {
  color: #92400e;
  font-weight: 700;
  text-decoration: underline;
  margin-left: 6px;
}

.outdated-banner a:hover { color: #451a03; }

/* Layout */
.docs-layout {
  max-width: 1400px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr) 220px;
  gap: 32px;
  padding: 0 24px;
  align-items: start;
}

.sidebar {
  position: sticky;
  top: calc(var(--header-h) + 20px);
  max-height: calc(100vh - var(--header-h) - 32px);
  overflow-y: auto;
  padding: 16px 0 32px;
  border-right: 1px solid var(--border);
  padding-right: 16px;
}

body.has-outdated-banner .sidebar,
body.has-outdated-banner .toc {
  top: calc(var(--header-h) + var(--banner-h) + 20px);
}

.sidebar-version-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  margin-bottom: 18px;
  background: var(--bg-alt);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.sidebar-date {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-muted);
}

.sidebar-group { margin-bottom: 22px; }

.sidebar-heading {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
  padding: 0 10px 6px;
}

.sidebar ul { list-style: none; }

.sidebar li a {
  display: block;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 14px;
  color: var(--text-secondary);
  text-decoration: none;
  transition: background 0.12s, color 0.12s;
}

.sidebar li a:hover {
  background: var(--code-bg);
  color: var(--text);
}

.sidebar li a.active {
  background: var(--accent-subtle);
  color: var(--accent);
  font-weight: 600;
}

/* Main Content */
.docs-main {
  min-width: 0;
  max-width: 800px;
  width: 100%;
  padding: 36px 0 64px;
}

.prose h1 {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.15;
  margin-bottom: 16px;
}

.prose h2 {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.02em;
  margin-top: 40px;
  margin-bottom: 14px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}

.prose h3 {
  font-size: 18px;
  font-weight: 600;
  margin-top: 28px;
  margin-bottom: 10px;
}

.prose h4 {
  font-size: 15px;
  font-weight: 600;
  margin-top: 20px;
  margin-bottom: 8px;
}

.heading-anchor {
  opacity: 0;
  color: var(--accent);
  text-decoration: none;
  font-weight: 400;
  margin-left: 6px;
  transition: opacity 0.15s;
}

.prose h2:hover .heading-anchor,
.prose h3:hover .heading-anchor,
.heading-anchor:focus-visible {
  opacity: 1;
}

.prose p { margin-bottom: 16px; color: var(--text); }
.prose ul, .prose ol { margin: 0 0 18px 22px; }
.prose li { margin-bottom: 8px; }
.prose li > p { margin-bottom: 8px; }
.prose hr { border: 0; border-top: 1px solid var(--border); margin: 32px 0; }

.prose a {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.prose a:hover { color: #b45309; }

.prose code {
  font-family: var(--mono);
  font-size: 0.875em;
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 5px;
}

.code-block {
  margin: 18px 0 22px;
  border: 1px solid #292524;
  border-radius: 10px;
  overflow: hidden;
  background: #1c1917;
  color: #f5f5f4;
}

.code-block-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  background: rgba(255, 255, 255, 0.04);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.code-lang {
  font-family: var(--mono);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #a8a29e;
}

.copy-btn {
  background: rgba(255, 255, 255, 0.08);
  color: #e7e5e4;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 5px;
  padding: 2px 10px;
  font-size: 12px;
  font-family: var(--sans);
  cursor: pointer;
}

.copy-btn:hover { background: rgba(255, 255, 255, 0.16); }

.code-block pre {
  padding: 16px;
  overflow-x: auto;
  font-family: var(--mono);
  font-size: 13px;
  line-height: 1.65;
}

.code-block code {
  background: transparent;
  border: 0;
  padding: 0;
  color: inherit;
  font-size: inherit;
}

.prose blockquote {
  margin: 18px 0 22px;
  padding: 14px 18px;
  background: var(--accent-subtle);
  border-left: 3px solid var(--accent);
  border-radius: 0 8px 8px 0;
  color: #44403c;
}

.prose blockquote p:last-child,
.prose blockquote ol:last-child,
.prose blockquote ul:last-child { margin-bottom: 0; }

.table-wrap {
  width: 100%;
  overflow-x: auto;
  margin: 18px 0 22px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-alt);
}

.prose table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}

.prose th, .prose td {
  padding: 10px 14px;
  text-align: left;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

.prose th {
  background: var(--code-bg);
  font-weight: 600;
  color: var(--text);
}

.prose tr:last-child td { border-bottom: 0; }

/* TOC */
.toc {
  position: sticky;
  top: calc(var(--header-h) + 20px);
  max-height: calc(100vh - var(--header-h) - 32px);
  overflow-y: auto;
  padding: 20px 0 32px;
  font-size: 13px;
}

.toc-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-muted);
  margin-bottom: 10px;
}

.toc ul { list-style: none; border-left: 1px solid var(--border); padding-left: 12px; }
.toc li { margin-bottom: 6px; }
.toc li.toc-l3 { padding-left: 12px; }
.toc a {
  color: var(--text-secondary);
  text-decoration: none;
  line-height: 1.4;
  display: block;
}
.toc a:hover { color: var(--accent); }

/* Pager & Footer */
.doc-pager {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 48px;
  padding-top: 24px;
  border-top: 1px solid var(--border);
}

.pager-link {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  background: var(--bg-alt);
  border: 1px solid var(--border);
  border-radius: 10px;
  text-decoration: none;
  transition: border-color 0.15s;
}

.pager-link:hover { border-color: var(--accent); }
.pager-next { text-align: right; }
.pager-label { font-size: 12px; color: var(--text-muted); }
.pager-title { font-size: 15px; font-weight: 600; color: var(--text); }

.docs-footer {
  margin-top: 40px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 13px;
  color: var(--text-muted);
}

.docs-footer-links { display: flex; gap: 18px; }
.docs-footer-links a { color: var(--text-secondary); text-decoration: none; }
.docs-footer-links a:hover { color: var(--accent); }

@media (max-width: 1120px) {
  .docs-layout { grid-template-columns: 240px minmax(0, 1fr); }
  .toc { display: none; }
}

@media (max-width: 820px) {
  .sidebar-toggle { display: inline-flex; }
  .top-links { display: none; }
  .search-box { width: 170px; }
  .search-results { width: min(320px, calc(100vw - 32px)); }
  .docs-layout { grid-template-columns: 1fr; }
  .sidebar {
    display: none;
    position: fixed;
    top: var(--header-h);
    left: 0;
    right: 0;
    bottom: 0;
    max-height: none;
    background: var(--bg);
    z-index: 95;
    padding: 20px 24px 40px;
    border-right: 0;
  }
  .sidebar.open { display: block; }
  .doc-pager { grid-template-columns: 1fr; }
}
`;

const DOCS_JS = `(() => {
  // Accessible version switcher (works on both landing page and docs pages).
  for (const select of document.querySelectorAll("[data-version-switcher]")) {
    select.addEventListener("change", () => {
      if (select.value) window.location.href = select.value;
    });
  }

  // Mobile sidebar drawer.
  const toggleBtn = document.querySelector("[data-sidebar-toggle]");
  const sidebar = document.querySelector("[data-sidebar]");
  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener("click", () => {
      const open = sidebar.classList.toggle("open");
      toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  // Code block copy buttons.
  for (const btn of document.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      const pre = btn.closest(".code-block")?.querySelector("pre");
      if (!pre) return;
      try {
        await navigator.clipboard.writeText(pre.textContent || "");
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = "Copy";
        }, 1500);
      } catch {
        btn.textContent = "Copy failed";
      }
    });
  }

  // Version-scoped client search.
  const input = document.querySelector("[data-search-input]");
  const resultsEl = document.querySelector("[data-search-results]");
  const indexUrl = document.body.getAttribute("data-search-index");
  if (!input || !resultsEl || !indexUrl) return;

  let indexPromise = null;
  function loadIndex() {
    if (!indexPromise) {
      indexPromise = fetch(indexUrl)
        .then((res) => (res.ok ? res.json() : { entries: [] }))
        .catch(() => ({ entries: [] }));
    }
    return indexPromise;
  }

  function escapeText(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function makeSnippet(body, query) {
    const lower = body.toLowerCase();
    const pos = lower.indexOf(query);
    if (pos < 0) return body.slice(0, 120);
    const start = Math.max(0, pos - 40);
    const end = Math.min(body.length, pos + query.length + 80);
    return (start > 0 ? "..." : "") + body.slice(start, end) + (end < body.length ? "..." : "");
  }

  async function runSearch() {
    const raw = input.value.trim();
    if (!raw) {
      resultsEl.hidden = true;
      resultsEl.innerHTML = "";
      return;
    }

    const data = await loadIndex();
    const terms = raw.toLowerCase().split(/\\s+/).filter(Boolean);
    const scored = [];

    for (const entry of data.entries || []) {
      const titleLower = entry.title.toLowerCase();
      const bodyLower = entry.body.toLowerCase();
      let score = 0;
      let matchedHeading = null;

      for (const term of terms) {
        if (titleLower.includes(term)) score += 12;
        if (bodyLower.includes(term)) score += 2;
        for (const h of entry.headings || []) {
          if (h.text.toLowerCase().includes(term)) {
            score += 6;
            if (!matchedHeading) matchedHeading = h;
          }
        }
      }

      if (score > 0) {
        const href = matchedHeading ? entry.url + "#" + matchedHeading.id : entry.url;
        const snippet = matchedHeading
          ? matchedHeading.text + " - " + makeSnippet(entry.body, terms[0])
          : makeSnippet(entry.body, terms[0]);
        scored.push({ score, title: entry.title, section: entry.section, href, snippet });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, 8);
    if (top.length === 0) {
      resultsEl.innerHTML = '<div class="search-empty">No matching docs in this version.</div>';
    } else {
      resultsEl.innerHTML = top
        .map(
          (item) =>
            '<a class="search-result-item" role="option" href="' +
            item.href +
            '"><div class="search-result-title"><span>' +
            escapeText(item.title) +
            '</span><span class="search-result-section">' +
            escapeText(item.section) +
            '</span></div><div class="search-result-snippet">' +
            escapeText(item.snippet) +
            "</div></a>",
        )
        .join("");
    }
    resultsEl.hidden = false;
  }

  input.addEventListener("input", () => {
    void runSearch();
  });
  input.addEventListener("focus", () => {
    void loadIndex();
    if (input.value.trim()) void runSearch();
  });

  document.addEventListener("keydown", (event) => {
    if (
      (event.key === "/" && document.activeElement !== input && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) ||
      ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")
    ) {
      event.preventDefault();
      input.focus();
      input.select();
    } else if (event.key === "Escape") {
      resultsEl.hidden = true;
    }
  });

  document.addEventListener("click", (event) => {
    if (!resultsEl.hidden && !event.target.closest(".search-box")) {
      resultsEl.hidden = true;
    }
  });
})();
`;

// ---------------------------------------------------------------------------
// Package catalog & llms.txt generators
// ---------------------------------------------------------------------------

function readPublicPackages(repoRoot) {
  const packagesDir = join(repoRoot, "packages");
  if (!existsSync(packagesDir)) return [];
  const packages = [];
  for (const dir of readdirSync(packagesDir).sort()) {
    const manifestPath = join(packagesDir, dir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const pkg = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (pkg.private) continue;
    packages.push({
      dir,
      name: pkg.name,
      version: pkg.version,
      description: pkg.description || "",
    });
  }
  return packages;
}

function generateLatestLlmsTxt(manifest, latestVersion, pages, publicPackages, basePath) {
  const lines = [
    "# CelsianJS",
    "",
    `> CelsianJS v${manifest.latestExact} (released ${latestVersion.released}) is a TypeScript backend framework built on Web Standard \`Request\`/\`Response\` APIs with a Fastify-style hook lifecycle, prefix-scoped plugin encapsulation, and schema validation (Zod, TypeBox, Valibot). \`@celsian/core\` has zero third-party runtime dependencies and runs on Node.js, Bun, Deno, Cloudflare Workers, AWS Lambda, Vercel, Fly.io, and Railway.`,
    "",
    `Canonical docs: ${SITE_ORIGIN}${basePath}/`,
    `Full corpus: ${SITE_ORIGIN}/llms-full.txt`,
    "",
    "Key runtime guarantees (v" + manifest.latestExact + "):",
    "",
    "- Test with `app.inject({ method, url, headers, payload, query, cookies })`. It returns a standard `Response` (`res.status`, `await res.json()`).",
    "- Fail-closed edge defaults: 5xx error details and RPC introspection (`/_rpc/openapi.json`, `/_rpc/manifest.json`) are hidden when `NODE_ENV`/`CELSIAN_ENV` is unset, `\"production\"`, or `process` is absent on edge runtimes. Opt into RPC introspection explicitly with `introspection: true` and `introspectionMiddlewares`.",
    "- `onSend` runs on early hook short-circuits (`onRequest`, `preParsing`, `preValidation`, `preHandler`, 404/405), preserving `cors()` and `security()` headers on 401/403/429 responses.",
    "- `transactionLifecycle()` commits on 1xx-3xx replies and rolls back on 4xx/5xx replies, thrown errors, failed commits, or aborted requests.",
    "- `@celsian/queue-redis` executes `nack()` and `redriveDeadLetters()` via atomic Lua scripts; static `.html`/`.htm` files are served with `cache-control: no-cache`.",
    "- `@celsian/adapter-vercel` defaults to `trustProxy: false`; `@celsian/adapter-fly` and `@celsian/adapter-railway` honor `serverEntry` and build non-root production containers.",
    "",
    "## Docs",
    "",
  ];

  for (const page of pages) {
    const url = `${SITE_ORIGIN}${pageHref(basePath, page.slug)}`;
    const summary = page.excerpt ? `: ${page.excerpt}` : "";
    lines.push(`- [${page.title}](${url})${summary}`);
  }
  lines.push(`- [Full Documentation Corpus](${SITE_ORIGIN}/llms-full.txt): complete single-file Markdown export of v${manifest.latestExact} guides and package catalog`);

  if (publicPackages.length > 0) {
    lines.push("", "## Packages", "");
    for (const pkg of publicPackages) {
      const desc = pkg.description ? `: ${pkg.description}` : "";
      lines.push(
        `- [${pkg.name}](${GITHUB_REPO}/blob/main/packages/${pkg.dir}/README.md) (v${pkg.version})${desc}`,
      );
    }
  }

  lines.push("", "## Versions", "");
  for (const ver of manifest.versions) {
    if (ver.status === "latest") {
      lines.push(
        `- [v${ver.id} (Latest, v${ver.exact})](${SITE_ORIGIN}/llms.txt): canonical newest release docs (${SITE_ORIGIN}/docs/)`,
      );
    } else {
      lines.push(
        `- [v${ver.id} (Archived, v${ver.exact})](${SITE_ORIGIN}/v/${ver.id}/llms.txt): archived minor snapshot (${SITE_ORIGIN}/v/${ver.id}/)`,
      );
    }
  }

  lines.push(
    "",
    "## Optional",
    "",
    `- [Changelog](${GITHUB_REPO}/blob/main/CHANGELOG.md): release history`,
    `- [GitHub Repository](${GITHUB_REPO}): source code, examples, and issue tracker`,
    "",
  );

  return lines.join("\n");
}

function generateLlmsFullTxt(manifest, latestVersion, pages, publicPackages) {
  const sections = [
    `# CelsianJS v${manifest.latestExact} - Full Documentation`,
    "",
    `> Release: v${manifest.latestExact} (${latestVersion.released})`,
    `> Canonical Docs: ${SITE_ORIGIN}/docs/`,
    `> Versioned Feeds: ${manifest.versions.map((v) => (v.status === "latest" ? `${SITE_ORIGIN}/llms.txt (v${v.id} latest)` : `${SITE_ORIGIN}/v/${v.id}/llms.txt (v${v.id} archived)`)).join(", ")}`,
    "",
    "---",
    "",
  ];

  for (const page of pages) {
    sections.push(`<!-- source: docs/${page.file} | url: ${SITE_ORIGIN}${pageHref("/docs", page.slug)} -->`);
    sections.push(page.markdown.trim());
    sections.push("", "---", "");
  }

  if (publicPackages.length > 0) {
    sections.push("## Public Packages Catalog", "");
    sections.push("| Package | Version | Description |");
    sections.push("| --- | --- | --- |");
    for (const pkg of publicPackages) {
      sections.push(`| \`${pkg.name}\` | ${pkg.version} | ${pkg.description} |`);
    }
    sections.push("");
  }

  return sections.join("\n");
}

function generateArchivedLlmsTxt(manifest, version, pages) {
  const basePath = `/v/${version.id}`;
  const lines = [
    `# CelsianJS v${version.id} (Archived - v${version.exact})`,
    "",
    `> Archived documentation snapshot for CelsianJS v${version.exact} (released ${version.released}). For the newest release (v${manifest.latestExact}), use ${SITE_ORIGIN}/llms.txt and ${SITE_ORIGIN}/docs/.`,
    "",
    "## Docs",
    "",
  ];

  for (const page of pages) {
    const url = `${SITE_ORIGIN}${pageHref(basePath, page.slug)}`;
    const summary = page.excerpt ? `: ${page.excerpt}` : "";
    lines.push(`- [${page.title}](${url})${summary}`);
  }

  lines.push(
    "",
    "## Latest Release",
    "",
    `- [CelsianJS v${manifest.latest} (Latest, v${manifest.latestExact})](${SITE_ORIGIN}/llms.txt): canonical newest release docs (${SITE_ORIGIN}/docs/)`,
    "",
  );

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Emit one version tree (/docs, /v/<latest>, or /v/<archived>)
// ---------------------------------------------------------------------------

function emitVersionTree({
  outDir,
  basePath,
  version,
  manifest,
  versionData,
  latestSlugs,
  versionSlugsMap,
  isArchived,
}) {
  const targetDir = join(outDir, basePath.replace(/^\//, ""));
  mkdirSync(targetDir, { recursive: true });

  const searchEntries = [];

  for (let idx = 0; idx < versionData.pages.length; idx++) {
    const page = versionData.pages[idx];
    const prevPage = idx > 0 ? versionData.pages[idx - 1] : null;
    const nextPage = idx + 1 < versionData.pages.length ? versionData.pages[idx + 1] : null;

    const headings = [];
    const rendered = renderMarkdown(page.markdown, {
      basePath,
      version,
      availableSlugs: versionData.slugs,
      headings,
      seenIds: new Map(),
    });

    const html = renderDocsPage({
      page,
      renderedHtml: rendered.html,
      headings: rendered.headings,
      sections: versionData.sections,
      prevPage,
      nextPage,
      version,
      manifest,
      basePath,
      isArchived,
      latestSlugs,
      versionSlugsMap,
    });

    const pageDir = page.slug === "index" ? targetDir : join(targetDir, page.slug);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, "index.html"), html, "utf8");

    searchEntries.push({
      slug: page.slug,
      title: page.title,
      section: page.section,
      url: pageHref(basePath, page.slug),
      headings: rendered.headings.map((h) => ({ id: h.id, text: h.text })),
      excerpt: page.excerpt,
      body: stripMarkdownForSearch(page.markdown),
    });
  }

  const searchIndex = {
    version: version.id,
    exact: version.exact,
    status: version.status,
    basePath,
    entries: searchEntries,
  };
  writeFileSync(join(targetDir, "search-index.json"), `${JSON.stringify(searchIndex, null, 2)}\n`, "utf8");
}

// ---------------------------------------------------------------------------
// Main builder
// ---------------------------------------------------------------------------

export function buildSite(options = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const siteDir = options.siteDir ?? here;
  const repoRoot = options.repoRoot ?? resolve(siteDir, "..");
  const docsDir = options.docsDir ?? join(repoRoot, "docs");
  const outDir = options.outDir ?? join(siteDir, "dist");

  const versionsPath = join(siteDir, "versions.json");
  if (!existsSync(versionsPath)) {
    throw new Error(`Missing versions manifest: ${versionsPath}`);
  }
  const manifest = JSON.parse(readFileSync(versionsPath, "utf8"));
  const latestVersion = manifest.versions.find((v) => v.status === "latest" && v.id === manifest.latest);
  if (!latestVersion) {
    throw new Error(`versions.json does not have a latest entry matching "${manifest.latest}"`);
  }

  // Load docs for every declared version first so the version switcher knows exact slug availability.
  const versionDataMap = new Map();
  const versionSlugsMap = new Map();
  for (const ver of manifest.versions) {
    const sourceDir = ver.status === "latest" ? docsDir : join(siteDir, "versions", ver.id);
    if (!existsSync(sourceDir)) {
      throw new Error(`Missing documentation source directory for v${ver.id}: ${sourceDir}`);
    }
    const data = loadVersionPages(sourceDir);
    versionDataMap.set(ver.id, data);
    versionSlugsMap.set(ver.id, data.slugs);
  }

  const latestData = versionDataMap.get(latestVersion.id);
  const latestSlugs = latestData.slugs;

  // Clean and recreate output directory.
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "assets"), { recursive: true });

  // Shared CSS/JS assets.
  writeFileSync(join(outDir, "assets", "docs.css"), DOCS_CSS, "utf8");
  writeFileSync(join(outDir, "assets", "docs.js"), DOCS_JS, "utf8");

  // Static root files.
  const ogPng = join(siteDir, "og.png");
  if (existsSync(ogPng)) {
    copyFileSync(ogPng, join(outDir, "og.png"));
  }
  writeFileSync(join(outDir, "versions.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  // Landing page (hydrate version switcher + footer version from versions.json).
  const landingSrc = readFileSync(join(siteDir, "index.html"), "utf8");
  const landingSwitcher = renderVersionSwitcher(manifest, latestVersion.id, null, versionSlugsMap, true);
  let landingHtml = landingSrc.replace(
    /<!-- VERSION_SWITCHER -->[\s\S]*?<!-- \/VERSION_SWITCHER -->/,
    landingSwitcher,
  );
  landingHtml = landingHtml.replace(
    /<!-- FOOTER_VERSION -->[\s\S]*?<!-- \/FOOTER_VERSION -->/,
    `CelsianJS v${escapeHtml(manifest.latestExact)}`,
  );
  landingHtml = landingHtml.replace(
    /<!-- VERSION_SWITCHER_SCRIPT -->/,
    `<script src="/assets/docs.js" defer></script>`,
  );
  writeFileSync(join(outDir, "index.html"), landingHtml, "utf8");

  // 1. Canonical newest release at /docs/...
  emitVersionTree({
    outDir,
    basePath: "/docs",
    version: latestVersion,
    manifest,
    versionData: latestData,
    latestSlugs,
    versionSlugsMap,
    isArchived: false,
  });

  // 2. Current-minor alias at /v/<latest>/... (canonical -> /docs/...)
  emitVersionTree({
    outDir,
    basePath: `/v/${latestVersion.id}`,
    version: latestVersion,
    manifest,
    versionData: latestData,
    latestSlugs,
    versionSlugsMap,
    isArchived: false,
  });

  // 3. Archived minor snapshots at /v/<id>/... (noindex + outdated banner)
  const publicPackages = readPublicPackages(repoRoot);

  for (const ver of manifest.versions) {
    if (ver.status === "latest") continue;
    const data = versionDataMap.get(ver.id);
    emitVersionTree({
      outDir,
      basePath: `/v/${ver.id}`,
      version: ver,
      manifest,
      versionData: data,
      latestSlugs,
      versionSlugsMap,
      isArchived: true,
    });

    const archivedLlms = generateArchivedLlmsTxt(manifest, ver, data.pages);
    writeFileSync(join(outDir, "v", ver.id, "llms.txt"), archivedLlms, "utf8");
  }

  // 4. Root /llms.txt, /llms-full.txt, and current-minor /v/<latest>/llms.txt
  const rootLlms = generateLatestLlmsTxt(manifest, latestVersion, latestData.pages, publicPackages, "/docs");
  const fullLlms = generateLlmsFullTxt(manifest, latestVersion, latestData.pages, publicPackages);
  const currentAliasLlms = generateLatestLlmsTxt(
    manifest,
    latestVersion,
    latestData.pages,
    publicPackages,
    `/v/${latestVersion.id}`,
  );

  writeFileSync(join(outDir, "llms.txt"), rootLlms, "utf8");
  writeFileSync(join(outDir, "llms-full.txt"), fullLlms, "utf8");
  writeFileSync(join(outDir, "v", latestVersion.id, "llms.txt"), currentAliasLlms, "utf8");

  return {
    outDir,
    latest: manifest.latest,
    latestExact: manifest.latestExact,
    versionsBuilt: manifest.versions.map((v) => v.id),
    latestPages: latestData.pages.length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = buildSite();
  console.log(
    `Built CelsianJS docs site in ${result.outDir} (latest: v${result.latestExact}, versions: ${result.versionsBuilt.join(", ")}, pages/version: ${result.latestPages})`,
  );
}
