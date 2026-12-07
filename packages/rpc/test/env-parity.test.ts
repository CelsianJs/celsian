// @celsian/rpc -- the environment rule matches @celsian/core's
//
// rpc does not depend on core, so it carries its own copy of the two env
// helpers. This test fails if the copies disagree on any combination.

import { afterEach, describe, expect, it } from "vitest";
import * as core from "../../core/src/env.js";
import { exposesErrorDetails, isProductionEnv } from "../src/router.js";

const saved = { NODE_ENV: process.env.NODE_ENV, CELSIAN_ENV: process.env.CELSIAN_ENV };

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const VALUES = [undefined, "production", "development", "test", "staging"];

describe("rpc env helpers", () => {
  it("agree with core's on every NODE_ENV and CELSIAN_ENV pair", () => {
    for (const nodeEnv of VALUES) {
      for (const celsianEnv of VALUES) {
        if (nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = nodeEnv;
        if (celsianEnv === undefined) delete process.env.CELSIAN_ENV;
        else process.env.CELSIAN_ENV = celsianEnv;
        const label = `${nodeEnv}/${celsianEnv}`;
        expect(isProductionEnv(), label).toBe(core.isProduction());
        expect(exposesErrorDetails(), label).toBe(core.exposesErrorDetails());
      }
    }
  });
});
