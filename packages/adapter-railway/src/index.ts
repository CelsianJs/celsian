// @celsian/adapter-railway -- Deploy CelsianJS apps to Railway
//
// Railway supports:
// - Automatic builds with Nixpacks (detects Node.js)
// - Custom Dockerfiles
// - Health checks
// - Environment variables
// - Private networking
//
// This adapter generates the deployment-specific files that Railway needs.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface RailwayAdapterOptions {
  /** Node.js major for the generated image (default: '24', an LTS line) */
  nodeVersion?: string;
  /** Health check path (default: '/health', the route `app.health()` serves) */
  healthCheckPath?: string;
  /** Enable Railway's restart policy (default: true) */
  restartPolicy?: boolean;
  /** Region hint -- Railway handles this via dashboard but we document it */
  region?: string;
  /** Whether to generate a Dockerfile (default: false -- let Nixpacks handle it) */
  dockerfile?: boolean;
}

export interface DeployAdapter {
  name: string;
  buildEnd(options: { serverEntry: string; clientDir: string; staticDir: string; outDir: string }): Promise<void>;
}

function assertSafeValue(label: string, value: string, pattern: RegExp): string {
  if (!pattern.test(value)) {
    throw new Error(`[celsian:adapter-railway] Invalid ${label}: ${JSON.stringify(value)}`);
  }
  return value;
}

function normalizeServerEntry(serverEntry: string | undefined): string {
  const raw = (serverEntry || "dist/index.js").replace(/^\.\//, "");
  if (!raw || raw.startsWith("/") || raw.includes("..") || /[\r\n"'\\`$;|&\0]/.test(raw)) {
    throw new Error(`[celsian:adapter-railway] Invalid serverEntry: ${JSON.stringify(serverEntry)}`);
  }
  return raw;
}

function entryCopyInstruction(entry: string): string {
  const slash = entry.indexOf("/");
  if (slash > 0) {
    const dir = entry.slice(0, slash);
    return `COPY --chown=celsian:celsian ${dir}/ ./${dir}/`;
  }
  return `COPY --chown=celsian:celsian ${entry} ./${entry}`;
}

/**
 * Create a Railway deployment adapter.
 *
 * Call `buildEnd()` from a post-build script. There is no `build.adapter` key in
 * `CelsianConfig`, so this is NOT referenced from `celsian.config.ts`.
 *
 * ```ts
 * import { railwayAdapter } from '@celsian/adapter-railway';
 *
 * const adapter = railwayAdapter({ healthCheckPath: '/health' });
 * await adapter.buildEnd({
 *   serverEntry: 'dist/index.js',
 *   clientDir: 'dist/client',
 *   staticDir: 'public',
 *   outDir: '.',
 * });
 * ```
 */
export function railwayAdapter(options: RailwayAdapterOptions = {}): DeployAdapter {
  const nodeVersion = assertSafeValue("nodeVersion", options.nodeVersion ?? "24", /^[0-9]+(?:\.[0-9]+){0,2}$/);
  const healthCheckPath = assertSafeValue(
    "healthCheckPath",
    options.healthCheckPath ?? "/health",
    /^\/[A-Za-z0-9._~/-]*$/,
  );
  const generateDockerfile = options.dockerfile ?? false;

  return {
    name: "railway",

    async buildEnd({ serverEntry, outDir }) {
      const entry = normalizeServerEntry(serverEntry);

      // 1. Generate Procfile -- Railway uses this to start the app
      const procfile = `web: node ${entry}\n`;
      await writeFile(join(outDir, "Procfile"), procfile);

      // 2. Generate railway.json -- deployment config
      const railwayConfig = {
        $schema: "https://railway.app/railway.schema.json",
        build: {
          builder: generateDockerfile ? "DOCKERFILE" : "NIXPACKS",
          nixpacksPlan: generateDockerfile
            ? undefined
            : {
                providers: ["node"],
                phases: {
                  setup: { nixPkgs: [`nodejs_${nodeVersion}`] },
                  install: { cmds: ["npm ci --omit=dev"] },
                },
              },
        },
        deploy: {
          startCommand: `node ${entry}`,
          healthcheckPath: healthCheckPath,
          healthcheckTimeout: 10,
          restartPolicyType: options.restartPolicy !== false ? "ON_FAILURE" : "NEVER",
          restartPolicyMaxRetries: 3,
        },
      };

      await writeFile(join(outDir, "railway.json"), `${JSON.stringify(railwayConfig, null, 2)}\n`);

      // 3. Optionally generate Dockerfile
      if (generateDockerfile) {
        const dockerfile = generateRailwayDockerfile(nodeVersion, healthCheckPath, entry);
        await writeFile(join(outDir, "Dockerfile"), dockerfile);
      }

      // 4. Generate .env.example for Railway env vars
      const envExample = [
        "# CelsianJS -- Railway Environment Variables",
        "# These are automatically injected by Railway",
        "",
        "# Server",
        "PORT=3000",
        "HOST=0.0.0.0",
        "NODE_ENV=production",
        "",
        "# Railway provides these automatically:",
        "# RAILWAY_ENVIRONMENT",
        "# RAILWAY_GIT_COMMIT_SHA",
        "# RAILWAY_SERVICE_NAME",
        "",
      ].join("\n");

      await writeFile(join(outDir, ".env.example"), envExample);

      console.log("[celsian:adapter-railway] Generated deployment files:");
      console.log("  → Procfile");
      console.log("  → railway.json");
      if (generateDockerfile) console.log("  → Dockerfile");
      console.log("  → .env.example");
    },
  };
}

function generateRailwayDockerfile(nodeVersion: string, healthCheckPath: string, serverEntry: string): string {
  const copyEntry = entryCopyInstruction(serverEntry);
  return `# CelsianJS -- Railway Dockerfile
# Generated by @celsian/adapter-railway

FROM node:${nodeVersion}-alpine AS base
WORKDIR /app

# Install dependencies
FROM base AS deps
COPY package.json package-lock.json* pnpm-lock.yaml* ./
RUN \\
  if [ -f pnpm-lock.yaml ]; then corepack enable && pnpm install --frozen-lockfile --prod; \\
  elif [ -f package-lock.json ]; then npm ci --omit=dev; \\
  else npm install --omit=dev; fi

# Production image
FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

# Don't run as root
RUN addgroup --system --gid 1001 celsian && \\
    adduser --system --uid 1001 celsian
USER celsian

COPY --from=deps --chown=celsian:celsian /app/node_modules ./node_modules
COPY --chown=celsian:celsian package.json ./
${copyEntry}

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \\
  CMD wget -qO- http://localhost:3000${healthCheckPath} || exit 1

CMD ["node", ${JSON.stringify(serverEntry)}]
`;
}

export default railwayAdapter;
