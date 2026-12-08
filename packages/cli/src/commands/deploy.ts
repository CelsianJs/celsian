// @celsian/cli: Deploy command: generates config files and deploys to platform CLIs

import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { AppProbeError, findDefaultEntry, probeApp } from "../utils/app-entry.js";
import { CliError, printJson } from "../utils/cli-error.js";
import { logger } from "../utils/logger.js";

export type DeployTarget = "vercel" | "lambda" | "cloudflare" | "fly" | "railway" | "docker";

const VALID_TARGETS: DeployTarget[] = ["vercel", "lambda", "cloudflare", "fly", "railway", "docker"];

// -- Auto-detection from existing config files ----------------------------------

const CONFIG_DETECTION: Array<[string, DeployTarget]> = [
  ["wrangler.toml", "cloudflare"],
  ["fly.toml", "fly"],
  ["vercel.json", "vercel"],
  ["railway.json", "railway"],
  ["template.yaml", "lambda"],
];

function autoDetectPlatform(): DeployTarget | null {
  const cwd = process.cwd();
  for (const [file, target] of CONFIG_DETECTION) {
    if (existsSync(resolve(cwd, file))) {
      return target;
    }
  }
  return null;
}

// -- CLI tool availability check -----------------------------------------------

function isCliAvailable(command: string): boolean {
  try {
    execSync(command, { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

// -- Discovering the user's app ---------------------------------------------------

/**
 * How the generated entrypoint should import the user's app. Discovered by
 * loading the entry the same way `celsian routes` does, so the generated file
 * wires up the real app instead of an empty placeholder.
 */
export interface AppImport {
  /** Module specifier to import from, relative to the generated file. */
  specifier: string;
  /** Whether the app is the default export or the named `app` export. */
  exportName: "default" | "app";
}

/** Fallback used when no app entry could be found (see `detectApp`). */
const FALLBACK_APP_IMPORT: AppImport = { specifier: "../src/index.js", exportName: "app" };

/**
 * Build the import statement for the user's app.
 * `generatedDir` is the directory the generated file lives in, relative to cwd.
 */
export function renderAppImport(app: AppImport): string {
  const binding = app.exportName === "default" ? "app" : "{ app }";
  return `import ${binding} from ${JSON.stringify(app.specifier)};`;
}

/**
 * Turn an absolute entry path into a specifier relative to the generated file,
 * rewritten to the `.js` extension that ESM/NodeNext resolution expects.
 */
function toSpecifier(entryPath: string, generatedFileDir: string): string {
  let rel = relative(generatedFileDir, entryPath).split("\\").join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel.replace(/\.(ts|mts|tsx)$/, ".js");
}

/** The user's entry and the export that holds the app, found once per run. */
interface DetectedApp {
  entryPath: string | null;
  exportName: "default" | "app";
}

/**
 * Locate the user's app entry and which export holds the app. Falls back to a
 * named `app` export (with a warning) when the entry cannot be found or
 * loaded, so `celsian deploy` still produces a file the user can fix by hand.
 */
async function detectApp(cwd: string, warn: WarnSink): Promise<DetectedApp> {
  const entryPath = findDefaultEntry(cwd);
  if (!entryPath) {
    warn(
      "Could not find an app entry (looked for src/index.ts, src/app.ts, src/server.ts, index.ts).",
      "The generated handler imports ../src/index.js -- adjust it to your entry point.",
    );
    return { entryPath: null, exportName: "app" };
  }

  try {
    const { exportName } = await probeApp(entryPath, cwd);
    return { entryPath, exportName };
  } catch (error) {
    if (!(error instanceof AppProbeError)) throw error;
    if (error.failure.reason === "no-app") {
      warn(
        `No CelsianApp export found in ${relative(cwd, entryPath)}.`,
        'Export your app as default or named "app". Assuming a named "app" export for now.',
      );
    } else {
      warn(
        `Could not load ${relative(cwd, entryPath)} to detect its app export.`,
        'Assuming a named "app" export -- check the generated handler before deploying.',
      );
    }
    return { entryPath, exportName: "app" };
  }
}

/** How a generated file at `generatedRelPath` imports the detected app. */
function appImportFor(cwd: string, detected: DetectedApp, generatedRelPath: string): AppImport {
  if (!detected.entryPath) return FALLBACK_APP_IMPORT;
  const generatedFileDir = dirname(resolve(cwd, generatedRelPath));
  return { specifier: toSpecifier(detected.entryPath, generatedFileDir), exportName: detected.exportName };
}

/**
 * Warn when the discovered entry calls `serve()` at module scope: importing it
 * from a serverless handler would start a listening HTTP server on every cold
 * start (and fails outright on Cloudflare Workers).
 */
function warnIfEntryServes(cwd: string, warn: WarnSink): void {
  const entryPath = findDefaultEntry(cwd);
  if (!entryPath) return;
  let source: string;
  try {
    source = readFileSync(entryPath, "utf-8");
  } catch {
    return;
  }
  // Unindented `serve(` means a top-level call. An indented one is inside some
  // guard (e.g. an entry-point check), which is exactly what we are asking for.
  if (!/^serve\s*\(/m.test(source)) return;
  warn(
    `${relative(cwd, entryPath)} calls serve() at module scope.`,
    "Serverless handlers import your entry, so serve() would start a server on every cold start.",
    "Guard it, e.g.: if (!process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME) serve(app);",
  );
}

/** Where a warning goes: printed for people, collected under `--json`. */
type WarnSink = (headline: string, ...details: string[]) => void;

// -- File templates per target --------------------------------------------------

const vercelIndex = (app: AppImport): string => `// Generated by: celsian deploy --platform vercel
// Imports the app exported from your entry file.

import { createVercelHandler } from "@celsian/adapter-vercel";
${renderAppImport(app)}

await app.ready();

export default createVercelHandler(app);
`;

const VERCEL_JSON = `{
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api" }
  ]
}
`;

const lambdaHandler = (app: AppImport): string => `// Generated by: celsian deploy --platform lambda
// Imports the app exported from your entry file.

import { createLambdaHandler } from "@celsian/adapter-lambda";
${renderAppImport(app)}

await app.ready();

export const handler = createLambdaHandler(app);
`;

const LAMBDA_TEMPLATE_YAML = `AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Description: CelsianJS API deployed via AWS SAM

Globals:
  Function:
    Runtime: nodejs24.x
    MemorySize: 256
    Timeout: 30
    Environment:
      Variables:
        NODE_ENV: production

Resources:
  ApiFunction:
    Type: AWS::Serverless::Function
    Properties:
      Handler: dist/lambda.handler
      Events:
        ApiGateway:
          Type: HttpApi
          Properties:
            Path: /{proxy+}
            Method: ANY
`;

const cloudflareWorker = (app: AppImport): string => `// Generated by: celsian deploy --platform cloudflare
// Imports the app exported from your entry file.

import { createCloudflareHandler } from "@celsian/adapter-cloudflare";
${renderAppImport(app)}

export default createCloudflareHandler(app);
`;

const WRANGLER_TOML = `name = "my-celsian-api"
main = "worker.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]

# Celsian reads NODE_ENV to sanitize error responses and apply production checks.
[vars]
NODE_ENV = "production"

# Uncomment to add KV namespaces, D1 databases, etc.
# [[kv_namespaces]]
# binding = "MY_KV"
# id = ""
`;

const FLY_TOML = `app = "my-celsian-api"
primary_region = "iad"

[build]
  dockerfile = "Dockerfile"

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = true
  auto_start_machines = true
  min_machines_running = 0

[[http_service.checks]]
  grace_period = "10s"
  interval = "30s"
  method = "GET"
  path = "/health"
  timeout = "5s"
`;

const DOCKERFILE = `FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* pnpm-lock.yaml* ./
RUN \\
  if [ -f pnpm-lock.yaml ]; then corepack enable && pnpm install --frozen-lockfile; \\
  elif [ -f package-lock.json ]; then npm ci; \\
  else npm install; fi
COPY . .
RUN npm run build

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* pnpm-lock.yaml* ./
RUN \\
  if [ -f pnpm-lock.yaml ]; then corepack enable && pnpm install --frozen-lockfile --prod; \\
  elif [ -f package-lock.json ]; then npm ci --omit=dev; \\
  else npm install --omit=dev; fi

FROM node:24-alpine
WORKDIR /app
# serve() binds 127.0.0.1 unless NODE_ENV=production or HOST is set, and a
# container must listen on all interfaces to be reachable.
ENV NODE_ENV=production
ENV HOST=0.0.0.0
RUN addgroup -g 1001 -S celsian && adduser -S celsian -u 1001
COPY --from=builder --chown=celsian:celsian /app/dist ./dist
COPY --from=builder --chown=celsian:celsian /app/package.json ./
COPY --from=deps --chown=celsian:celsian /app/node_modules ./node_modules
USER celsian
EXPOSE 3000
CMD ["node", "dist/index.js"]
`;

const DOCKERIGNORE = `node_modules
dist
.git
*.md
.env*
`;

const RAILWAY_JSON = `{
  "$schema": "https://railway.com/railway.schema.json",
  "build": {
    "builder": "DOCKERFILE",
    "dockerfilePath": "Dockerfile"
  },
  "deploy": {
    "startCommand": "node dist/index.js",
    "healthcheckPath": "/health",
    "healthcheckTimeout": 300,
    "restartPolicyType": "ON_FAILURE"
  }
}
`;

const PROCFILE = `web: NODE_ENV=production HOST=0.0.0.0 node dist/index.js
`;

// -- Target -> files mapping ----------------------------------------------------

/**
 * Files generated for a target. `resolveApp` is called only for targets whose
 * entrypoint imports the user's app, and receives the generated file's path so
 * the import specifier is relative to it.
 */
export function getFilesForTarget(
  target: DeployTarget,
  resolveApp: (generatedRelPath: string) => AppImport = () => FALLBACK_APP_IMPORT,
): Array<[string, string]> {
  switch (target) {
    case "vercel":
      return [
        ["api/index.ts", vercelIndex(resolveApp("api/index.ts"))],
        ["vercel.json", VERCEL_JSON],
      ];
    case "lambda":
      return [
        ["lambda.ts", lambdaHandler(resolveApp("lambda.ts"))],
        ["template.yaml", LAMBDA_TEMPLATE_YAML],
      ];
    case "cloudflare":
      return [
        ["worker.ts", cloudflareWorker(resolveApp("worker.ts"))],
        ["wrangler.toml", WRANGLER_TOML],
      ];
    case "fly":
      return [
        ["Dockerfile", DOCKERFILE],
        ["fly.toml", FLY_TOML],
        [".dockerignore", DOCKERIGNORE],
      ];
    case "railway":
      return [
        ["Dockerfile", DOCKERFILE],
        ["railway.json", RAILWAY_JSON],
        ["Procfile", PROCFILE],
      ];
    case "docker":
      return [
        ["Dockerfile", DOCKERFILE],
        [".dockerignore", DOCKERIGNORE],
      ];
  }
}

// -- Platform adapter packages ----------------------------------------------------

/** Celsian adapter package imported by the generated handler file, per target. */
export const ADAPTER_PACKAGES: Partial<Record<DeployTarget, string>> = {
  vercel: "@celsian/adapter-vercel",
  lambda: "@celsian/adapter-lambda",
  cloudflare: "@celsian/adapter-cloudflare",
};

// -- Platform CLI commands -------------------------------------------------------

interface PlatformCli {
  checkCmd: string;
  installHint: string;
  deployCmd: string;
}

const PLATFORM_CLIS: Partial<Record<DeployTarget, PlatformCli>> = {
  cloudflare: {
    checkCmd: "npx wrangler --version",
    installHint: "npm install -D wrangler",
    deployCmd: "npx wrangler deploy",
  },
  fly: {
    checkCmd: "flyctl version",
    installHint: "https://fly.io/docs/hands-on/install-flyctl/",
    deployCmd: "flyctl deploy",
  },
  lambda: {
    checkCmd: "sam --version",
    installHint: "https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html",
    deployCmd: "sam build && sam deploy --guided",
  },
  vercel: {
    checkCmd: "npx vercel --version",
    installHint: "npm install -g vercel",
    deployCmd: "npx vercel deploy",
  },
  railway: {
    checkCmd: "railway version",
    installHint: "npm install -g @railway/cli",
    deployCmd: "railway up",
  },
};

// -- Next-steps output ----------------------------------------------------------

const SERVERLESS_NOTE =
  "Note: Background tasks (app.task/app.enqueue) and cron jobs (app.cron) require a long-running server.\n      For serverless, use platform-native scheduling instead.";

/**
 * A Docker image name for the project: its package.json name (scope folded
 * in, lowercased), else the directory name, else `app`.
 */
export function dockerImageName(cwd: string): string {
  let name = "";
  try {
    const pkg = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf-8")) as { name?: unknown };
    if (typeof pkg.name === "string") name = pkg.name;
  } catch {
    // No readable package.json: fall back to the directory name.
  }
  if (!name) name = basename(cwd);
  const image = name
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  return image || "app";
}

/** What to run next, and an optional note, for each target. */
function nextSteps(target: DeployTarget, cwd: string): { step: string; note?: string } {
  switch (target) {
    case "vercel":
      return { step: "Run `vercel deploy` to deploy. api/index.ts already imports your app.", note: SERVERLESS_NOTE };
    case "lambda":
      return {
        step: "Run `sam build && sam deploy --guided`. lambda.ts already imports your app.",
        note: SERVERLESS_NOTE,
      };
    case "cloudflare":
      return { step: "Run `npx wrangler deploy`. worker.ts already imports your app.", note: SERVERLESS_NOTE };
    case "fly":
      return { step: "Run `flyctl launch` then `flyctl deploy`." };
    case "railway":
      return { step: "Push to git, Railway auto-deploys. Or run `railway up`." };
    case "docker": {
      const image = dockerImageName(cwd);
      return { step: `Run \`docker build -t ${image} .\` then \`docker run -p 3000:3000 ${image}\`.` };
    }
  }
}

// -- Main command ---------------------------------------------------------------

export interface DeployOptions {
  /** Also build and run the platform CLI. */
  deploy?: boolean;
  /** Print one JSON document instead of progress output. Not allowed with `deploy`. */
  json?: boolean;
}

export async function deployCommand(targetOrNull: string | null, options: DeployOptions = {}): Promise<void> {
  const json = options.json === true;
  const shouldDeploy = options.deploy === true;
  const warnings: string[] = [];
  const warn: WarnSink = (headline, ...details) => {
    if (json) {
      warnings.push([headline, ...details].join(" "));
      return;
    }
    logger.warn(headline);
    for (const detail of details) logger.dim(`  ${detail}`);
  };

  if (json && shouldDeploy) {
    // The platform CLIs write to the same stdout the JSON document needs.
    throw new CliError("USAGE", "--json and --deploy cannot be combined: --deploy streams the platform CLI's output.");
  }

  let target = targetOrNull;

  // Auto-detect platform if not specified
  if (!target) {
    const detected = autoDetectPlatform();
    if (!detected) {
      throw new CliError("NO_PLATFORM", "No platform specified and none could be auto-detected.", [
        "Usage: celsian deploy --platform <vercel|lambda|cloudflare|fly|railway|docker>",
        "Or create a config file (wrangler.toml, fly.toml, vercel.json, etc.) for auto-detection.",
      ]);
    }
    if (!json) logger.info(`Auto-detected platform: ${detected}`);
    target = detected;
  }

  if (!VALID_TARGETS.includes(target as DeployTarget)) {
    throw new CliError(
      "UNKNOWN_TARGET",
      `Unknown deploy target: "${target}". Valid targets: ${VALID_TARGETS.join(", ")}`,
    );
  }
  const platform = target as DeployTarget;

  const cwd = process.cwd();
  const generated: string[] = [];
  const skipped: string[] = [];

  // Only probe the user's app for targets whose entrypoint imports it, and
  // only once per run (loading the entry spawns tsx).
  const needsApp = platform === "vercel" || platform === "lambda" || platform === "cloudflare";
  let detected: DetectedApp | null = null;
  if (needsApp) {
    if (!json) logger.info("Locating your app entry...");
    detected = await detectApp(cwd, warn);
  }
  const resolveApp = (generatedRelPath: string): AppImport =>
    appImportFor(cwd, detected as DetectedApp, generatedRelPath);

  const files = getFilesForTarget(platform, needsApp ? resolveApp : undefined);

  for (const [relPath, content] of files) {
    const absPath = resolve(cwd, relPath);
    if (existsSync(absPath)) {
      skipped.push(relPath);
      continue;
    }
    const dir = dirname(absPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(absPath, content, "utf-8");
    generated.push(relPath);
  }

  const adapterPkg = ADAPTER_PACKAGES[platform] ?? null;
  if (needsApp) warnIfEntryServes(cwd, warn);
  const next = nextSteps(platform, cwd);

  if (json) {
    printJson({
      ok: true,
      target: platform,
      generated,
      skipped,
      adapterPackage: adapterPkg,
      nextStep: next.step,
      ...(next.note ? { note: next.note } : {}),
      warnings,
    });
    return;
  }

  // Print results
  if (generated.length > 0) {
    logger.success(`Generated ${generated.length} file(s) for ${platform}:`);
    for (const f of generated) {
      logger.dim(`  + ${f}`);
    }
  }
  if (skipped.length > 0) {
    logger.warn(`Skipped ${skipped.length} file(s) (already exist):`);
    for (const f of skipped) {
      logger.dim(`  ~ ${f}`);
    }
  }

  // The generated handler imports the platform adapter: tell the user the
  // exact install command so the next step never fails on a missing package.
  if (adapterPkg) {
    console.log("");
    logger.info(`Install the platform adapter (required by the generated handler):`);
    logger.bold(`  npm install ${adapterPkg}`);
  }

  const platformCli = PLATFORM_CLIS[platform];

  if (shouldDeploy && platformCli) {
    // Check CLI availability
    if (!isCliAvailable(platformCli.checkCmd)) {
      throw new CliError("PLATFORM_CLI_NOT_FOUND", `Platform CLI not found for ${platform}.`, [
        `Install it: ${platformCli.installHint}`,
      ]);
    }

    // Build first
    logger.info("Building app...");
    try {
      execSync("npx celsian build", { cwd, stdio: "inherit" });
    } catch {
      throw new CliError("BUILD_FAILED", "Build failed. Fix build errors and try again.");
    }

    // Deploy
    logger.info(`Deploying to ${platform}...`);
    try {
      execSync(platformCli.deployCmd, { cwd, stdio: "inherit" });
      logger.success(`Deployed to ${platform} successfully!`);
    } catch {
      throw new CliError("DEPLOY_FAILED", `Deployment to ${platform} failed. Check the output above for details.`);
    }
  } else {
    console.log("");
    logger.info(next.step);
    if (next.note) {
      console.log("");
      logger.dim(next.note);
    }
  }
}
