// @celsian/cli -- each `celsian deploy` target boots a reachable, production app
//
// The generated Dockerfile ran `node dist/index.js` with neither NODE_ENV nor
// HOST set, so serve() bound 127.0.0.1, which `docker run -p` cannot reach,
// and thrown errors went out with their message and stack. These tests read
// the environment each target's generated files set, boot an app under
// exactly that environment through the runtime the target uses, and check
// the bind address and the error body.

import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCloudflareHandler } from "../../adapter-cloudflare/src/index.js";
import { createLambdaHandler, type LambdaEvent } from "../../adapter-lambda/src/index.js";
import { createApp, serve } from "../../core/src/index.js";
import { type DeployTarget, getFilesForTarget } from "../src/commands/deploy.js";

const ENV_KEYS = ["NODE_ENV", "CELSIAN_ENV", "HOST", "PORT"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

function file(target: DeployTarget, name: string): string {
  const found = getFilesForTarget(target).find(([path]) => path === name);
  if (!found) throw new Error(`${target} generates no ${name}`);
  return found[1];
}

/** `ENV KEY=value` lines of a Dockerfile's final stage. */
function dockerfileEnv(dockerfile: string): Record<string, string> {
  const finalStage = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
  return Object.fromEntries([...finalStage.matchAll(/^ENV (\w+)=(\S+)$/gm)].map((m) => [m[1], m[2]]));
}

/** `KEY=value` assignments before the command on the Procfile's web line. */
function procfileEnv(procfile: string): Record<string, string> {
  const command = /^web: (.*)$/m.exec(procfile)?.[1] ?? "";
  return Object.fromEntries([...command.matchAll(/(\w+)=(\S+) /g)].map((m) => [m[1], m[2]]));
}

function app() {
  const created = createApp();
  created.get("/health", () => ({ status: "ok" }));
  created.get("/boom", () => {
    throw new Error("password=hunter2");
  });
  return created;
}

async function bootContainer(env: Record<string, string>): Promise<{ host: string; health: number; boom: string }> {
  Object.assign(process.env, env);
  let address: AddressInfo | undefined;
  const server = await serve(app(), {
    port: 0,
    handleFatalErrors: false,
    shutdownTimeout: 200,
    onReady: (info) => {
      address = { address: info.host, port: info.port, family: "" };
    },
  });
  try {
    if (!address) throw new Error("serve() did not report ready");
    const base = `http://127.0.0.1:${address.port}`;
    const health = (await fetch(`${base}/health`)).status;
    const boom = await (await fetch(`${base}/boom`)).text();
    return { host: address.address, health, boom };
  } finally {
    await server.close();
  }
}

describe("container targets listen on all interfaces in production", () => {
  it.each(["docker", "fly", "railway"] as const)("%s", async (target) => {
    const env = dockerfileEnv(file(target, "Dockerfile"));
    expect(env).toMatchObject({ NODE_ENV: "production", HOST: "0.0.0.0" });
    const booted = await bootContainer(env);
    expect(booted.host).toBe("0.0.0.0");
    expect(booted.health).toBe(200);
    expect(booted.boom).not.toContain("hunter2");
  });

  it("railway builds the Dockerfile, and its Procfile sets the same environment", () => {
    expect(JSON.parse(file("railway", "railway.json")).build.builder).toBe("DOCKERFILE");
    expect(procfileEnv(file("railway", "Procfile"))).toEqual({ NODE_ENV: "production", HOST: "0.0.0.0" });
  });
});

describe("serverless targets run in production", () => {
  it("lambda: template.yaml sets NODE_ENV, and the handler sanitizes a thrown error", async () => {
    const env = /NODE_ENV: (\S+)/.exec(file("lambda", "template.yaml"))?.[1];
    expect(env).toBe("production");
    process.env.NODE_ENV = env;
    const event = {
      version: "2.0",
      rawPath: "/boom",
      rawQueryString: "",
      headers: { host: "x.execute-api.us-east-1.amazonaws.com" },
      requestContext: { http: { method: "GET", path: "/boom", sourceIp: "203.0.113.7" } },
      isBase64Encoded: false,
    } as unknown as LambdaEvent;
    const result = await createLambdaHandler(app())(event);
    expect(result.statusCode).toBe(500);
    expect(result.body).not.toContain("hunter2");
  });

  it("cloudflare: wrangler.toml sets NODE_ENV as a var, and the worker sanitizes a thrown error", async () => {
    const vars = file("cloudflare", "wrangler.toml").split("[vars]")[1] ?? "";
    const env = /^NODE_ENV = "(\w+)"$/m.exec(vars)?.[1];
    expect(env).toBe("production");
    // nodejs_compat (compatibility date 2025-04-01 or later) copies vars into process.env.
    process.env.NODE_ENV = env;
    const worker = createCloudflareHandler(app());
    const response = await worker.fetch(
      new Request("https://worker.example/boom"),
      {},
      {
        waitUntil: () => {},
        passThroughOnException: () => {},
      },
    );
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("hunter2");
  });

  it("vercel: the platform sets NODE_ENV=production, and no generated file overrides it", () => {
    for (const [, content] of getFilesForTarget("vercel")) expect(content).not.toContain("NODE_ENV");
  });
});
