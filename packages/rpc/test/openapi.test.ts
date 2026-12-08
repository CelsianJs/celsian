import { describe, expect, it } from "vitest";
import { generateOpenAPI } from "../src/openapi.js";
import type { ProcedureDefinition } from "../src/types.js";

describe("generateOpenAPI", () => {
  it("should generate valid OpenAPI 3.1 spec", () => {
    const routes = new Map<string, ProcedureDefinition>();
    routes.set("users.list", {
      type: "query",
      handler: async () => [],
      middlewares: [],
    });
    routes.set("users.create", {
      type: "mutation",
      handler: async () => ({}),
      middlewares: [],
    });

    const spec = generateOpenAPI(routes);
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("Celsian RPC API");
    // Queries are GETs, mutations are POSTs, and nothing else is listed.
    expect(Object.keys(spec.paths).sort()).toEqual(["/_rpc/users.create", "/_rpc/users.list"]);
    expect(Object.keys(spec.paths["/_rpc/users.list"] ?? {})).toEqual(["get"]);
    expect(Object.keys(spec.paths["/_rpc/users.create"] ?? {})).toEqual(["post"]);
  });

  it("should use custom info", () => {
    const spec = generateOpenAPI(new Map(), {
      title: "My API",
      version: "2.0.0",
      description: "Test API",
    });
    expect(spec.info.title).toBe("My API");
    expect(spec.info.version).toBe("2.0.0");
    expect(spec.info.description).toBe("Test API");
  });

  it("should use custom base path", () => {
    const routes = new Map<string, ProcedureDefinition>();
    routes.set("ping", {
      type: "query",
      handler: async () => "pong",
      middlewares: [],
    });

    const spec = generateOpenAPI(routes, undefined, "/api/rpc");
    expect(Object.keys(spec.paths)).toEqual(["/api/rpc/ping"]);
  });

  it("should include schema info when present", () => {
    const routes = new Map<string, ProcedureDefinition>();
    routes.set("test", {
      type: "mutation",
      handler: async () => ({}),
      middlewares: [],
      inputSchema: {
        validate: () => ({ success: true }),
        toJsonSchema: () => ({ type: "object", properties: { name: { type: "string" } } }),
        _input: undefined,
        _output: undefined,
      },
      outputSchema: {
        validate: () => ({ success: true }),
        toJsonSchema: () => ({ type: "object", properties: { id: { type: "number" } } }),
        _input: undefined,
        _output: undefined,
      },
    });

    const spec = generateOpenAPI(routes);
    const op = spec.paths["/_rpc/test"].post as {
      requestBody: { content: Record<string, { schema: Record<string, unknown> }> };
      responses: Record<string, { content: Record<string, { schema: Record<string, unknown> }> }>;
    };
    expect(op.requestBody.content["application/json"].schema).toEqual({
      type: "object",
      properties: { name: { type: "string" } },
    });
    expect(op.responses["200"].content["application/json"].schema).toEqual({
      type: "object",
      properties: { id: { type: "number" } },
    });
  });
});
