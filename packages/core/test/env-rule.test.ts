// @celsian/core -- one rule for the environment, and sanitized errors by default
//
// Three rules used to disagree: the error handler and rpc sanitized on
// NODE_ENV or CELSIAN_ENV = production, HttpError showed details only on an
// explicit development value, and reply.internalServerError() looked at
// NODE_ENV alone. With neither variable set, a thrown Error's message and
// stack went to the client.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { defaultHost } from "../src/config.js";
import { exposesErrorDetails, isProduction } from "../src/env.js";
import { HttpError } from "../src/errors.js";

const saved = { NODE_ENV: process.env.NODE_ENV, CELSIAN_ENV: process.env.CELSIAN_ENV, HOST: process.env.HOST };

function setEnv(nodeEnv: string | undefined, celsianEnv: string | undefined): void {
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  if (celsianEnv === undefined) delete process.env.CELSIAN_ENV;
  else process.env.CELSIAN_ENV = celsianEnv;
}

beforeEach(() => {
  delete process.env.HOST;
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("isProduction() and exposesErrorDetails()", () => {
  it.each([
    [undefined, undefined, false, false],
    ["production", undefined, true, false],
    [undefined, "production", true, false],
    ["development", "production", true, false],
    ["production", "development", true, false],
    ["development", undefined, false, true],
    ["test", undefined, false, true],
    [undefined, "development", false, true],
    ["staging", undefined, false, false],
  ])("NODE_ENV=%s CELSIAN_ENV=%s", (nodeEnv, celsianEnv, production, details) => {
    setEnv(nodeEnv, celsianEnv);
    expect(isProduction()).toBe(production);
    expect(exposesErrorDetails()).toBe(details);
  });
});

async function errorBodies(): Promise<{
  thrown: Record<string, unknown>;
  helper: Record<string, unknown>;
  http: Record<string, unknown>;
}> {
  const app = createApp();
  app.get("/thrown", () => {
    throw new Error("password=hunter2");
  });
  app.get("/helper", (_req, reply) => reply.internalServerError("password=hunter2"));
  app.get("/http", () => {
    throw new HttpError(500, "password=hunter2");
  });
  const read = async (url: string) => (await (await app.inject({ url })).json()) as Record<string, unknown>;
  return { thrown: await read("/thrown"), helper: await read("/helper"), http: await read("/http") };
}

describe("5xx error bodies follow the one rule", () => {
  it.each([
    [undefined, undefined],
    [undefined, "production"],
    ["production", undefined],
    ["staging", undefined],
  ])("are sanitized with NODE_ENV=%s CELSIAN_ENV=%s", async (nodeEnv, celsianEnv) => {
    setEnv(nodeEnv, celsianEnv);
    const { thrown, helper, http } = await errorBodies();
    for (const body of [thrown, helper, http]) {
      expect(body.error).toBe("Internal Server Error");
      expect(body.stack).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("hunter2");
    }
  });

  it.each([["development"], ["test"]])("carry the message and stack with NODE_ENV=%s", async (nodeEnv) => {
    setEnv(nodeEnv, undefined);
    const { thrown, helper, http } = await errorBodies();
    expect(thrown.error).toBe("password=hunter2");
    expect(typeof thrown.stack).toBe("string");
    expect(helper.error).toBe("password=hunter2");
    expect(http.error).toBe("password=hunter2");
  });
});

describe("the default bind address follows the same rule", () => {
  it("binds all interfaces with CELSIAN_ENV=production, loopback otherwise", () => {
    setEnv(undefined, "production");
    expect(defaultHost()).toBe("0.0.0.0");
    setEnv(undefined, undefined);
    expect(defaultHost()).toBe("127.0.0.1");
  });
});
