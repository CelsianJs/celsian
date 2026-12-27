#!/usr/bin/env node
// Uploads the built site/dist to Vura (celsianjs.com). Build it first with
// `node site/build.mjs`. Needs VURA_TOKEN or a signed-in vura-platform.
//
// The redirects stay in site/vercel.json, where docs:snapshot keeps them. This
// copies them into site/vura.json with the two headers Vercel sends by itself.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const site = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "site");
const project = "e62e29dd-dd07-4f3a-a0f5-e40774a7fabf";

if (!existsSync(join(site, "dist", "index.html"))) {
  console.error("There is no site/dist. Run node site/build.mjs first.");
  process.exit(1);
}

const { redirects = [] } = JSON.parse(readFileSync(join(site, "vercel.json"), "utf8"));
const headers = [
  {
    source: "/(.*)",
    headers: { "Strict-Transport-Security": "max-age=63072000", "Access-Control-Allow-Origin": "*" },
  },
];
writeFileSync(join(site, "vura.json"), `${JSON.stringify({ headers, redirects }, null, 2)}\n`);

const args = ["--yes", "vura-platform@0.6.5", "deploy", "--cwd", site, "--project", project, "--prod"];
process.exit(spawnSync("npx", args, { stdio: "inherit" }).status ?? 1);
