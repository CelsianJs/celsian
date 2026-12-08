// create-celsian -- every template answers the health check `celsian deploy` configures
//
// The Fly and Railway configs written by `celsian deploy` probe GET /health.
// The rest-api and rpc-api templates had no such route, so a deploy of either
// failed its first health check.

import { describe, expect, it } from "vitest";
import { basicTemplate } from "../src/templates/basic.js";
import { bunTemplate } from "../src/templates/bun.js";
import { fullTemplate } from "../src/templates/full.js";
import { restApiTemplate } from "../src/templates/rest-api.js";
import { rpcApiTemplate } from "../src/templates/rpc-api.js";

const TEMPLATES: Record<string, Record<string, string>> = {
  basic: basicTemplate,
  bun: bunTemplate,
  full: fullTemplate,
  "rest-api": restApiTemplate,
  "rpc-api": rpcApiTemplate,
};

describe("GET /health in every template", () => {
  it.each(Object.keys(TEMPLATES))("%s registers it", (name) => {
    const sources = Object.entries(TEMPLATES[name] ?? {})
      .filter(([path]) => /^src\/.*\.(ts|js)$/.test(path))
      .map(([, source]) => source)
      .join("\n");
    expect(sources).toMatch(/app\.get\(\s*['"]\/health['"]/);
  });
});
