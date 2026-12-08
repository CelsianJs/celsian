// @celsian/core -- the undici behaviour serve()'s hot path relies on.
//
// NodeRequest (node-request.ts) and FastResponse (fast-response.ts) stand in
// for undici's Request and Response on Node. Each relies on a few facts about
// undici that no type checks. These tests pin them, so a Node upgrade that
// changes one fails here instead of in production. CI runs them on every Node
// line in the test matrix.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { FAST_BODY_READERS, fastResponse, getFastPayload } from "../src/fast-response.js";
import {
  createNodeRequest,
  DELEGATED_GETTERS,
  DELEGATED_METHODS,
  iterableBody,
  NodeRequest,
} from "../src/node-request.js";

/** Function and accessor members of a prototype, by name, without the bookkeeping ones. */
function members(proto: object): string[] {
  const names: string[] = [];
  for (const key of Reflect.ownKeys(proto)) {
    if (typeof key === "symbol" || key === "constructor") continue;
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    if (descriptor === undefined) continue;
    if (typeof descriptor.get === "function" || typeof descriptor.value === "function") names.push(key);
  }
  return names.sort();
}

/** Call body member `name` on `target` and return what it read, as text (JSON for json()). */
async function readAs(target: Request | Response, name: string): Promise<string> {
  const value: unknown = Reflect.apply(Reflect.get(target, name), target, []);
  if (name === "textStream") {
    let out = "";
    for await (const chunk of value as AsyncIterable<string>) out += chunk;
    return out;
  }
  const resolved = await value;
  if (name === "json") return JSON.stringify(resolved);
  if (typeof resolved === "string") return resolved;
  if (resolved instanceof Blob) return resolved.text();
  if (resolved instanceof ArrayBuffer || resolved instanceof Uint8Array) return new TextDecoder().decode(resolved);
  throw new Error(`${name} returned ${String(resolved)}`);
}

describe("undici Request, as NodeRequest uses it", () => {
  it("has no member NodeRequest neither defines nor delegates", () => {
    const own = new Set(Object.getOwnPropertyNames(NodeRequest.prototype));
    const delegated = new Set<string>([...DELEGATED_GETTERS, ...DELEGATED_METHODS]);
    const unhandled = members(Request.prototype).filter((name) => !own.has(name) && !delegated.has(name));
    expect(unhandled).toEqual([]);
  });

  it("delegates every listed member the platform has, and no other", () => {
    for (const name of [...DELEGATED_GETTERS, ...DELEGATED_METHODS]) {
      expect(Object.hasOwn(NodeRequest.prototype, name), name).toBe(name in Request.prototype);
    }
  });

  it("accepts an async iterable as a body and pulls it only when the body is read", async () => {
    let pulled = false;
    async function* chunks(): AsyncGenerator<Uint8Array> {
      pulled = true;
      yield new TextEncoder().encode("he");
      yield new TextEncoder().encode("llo");
    }
    const request = new Request("http://localhost/", {
      method: "POST",
      body: iterableBody(chunks()),
      duplex: "half",
    } as RequestInit);
    expect(pulled).toBe(false);
    expect(await request.text()).toBe("hello");
    expect(pulled).toBe(true);
  });
});

describe("NodeRequest over a real IncomingMessage", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  async function withRequest(body: string, inspect: (request: Request) => Promise<unknown>): Promise<unknown> {
    let result: unknown;
    const server = createServer((req: IncomingMessage, res) => {
      const request = createNodeRequest(req, `http://localhost${req.url}`);
      inspect(request).then(
        (value) => {
          result = value;
          res.end("ok");
        },
        (error: unknown) => {
          result = error;
          res.end("error");
        },
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    const { port } = server.address() as AddressInfo;
    await fetch(`http://127.0.0.1:${port}/path`, { method: "POST", body, headers: { "content-type": "text/plain" } });
    return result;
  }

  it("is a Request whose delegated getters answer like undici's", async () => {
    const result = await withRequest("x", async (request) => ({
      isRequest: request instanceof Request,
      cache: request.cache,
      credentials: request.credentials,
      mode: request.mode,
      redirect: request.redirect,
      keepalive: request.keepalive,
    }));
    const plain = new Request("http://localhost/path", { method: "POST", body: "x", duplex: "half" } as RequestInit);
    expect(result).toEqual({
      isRequest: true,
      cache: plain.cache,
      credentials: plain.credentials,
      mode: plain.mode,
      redirect: plain.redirect,
      keepalive: plain.keepalive,
    });
  });

  it("reads the body through every delegated body method", async () => {
    for (const name of DELEGATED_METHODS) {
      if (!(name in Request.prototype)) continue;
      expect(await withRequest('"hello"', (request) => readAs(request, name)), name).toBe('"hello"');
    }
  });
});

describe("undici Response, as FastResponse uses it", () => {
  it("keeps headers, body and bodyUsed as prototype accessors", () => {
    for (const name of ["headers", "body", "bodyUsed"]) {
      expect(typeof Object.getOwnPropertyDescriptor(Response.prototype, name)?.get, name).toBe("function");
    }
  });

  it("has no body member FastResponse does not answer", () => {
    const notBody = new Set(["type", "url", "redirected", "status", "ok", "statusText", "headers"]);
    const handled = new Set<string>([...FAST_BODY_READERS, "body", "bodyUsed", "clone"]);
    const unhandled = members(Response.prototype).filter((name) => !notBody.has(name) && !handled.has(name));
    expect(unhandled).toEqual([]);
  });

  it("gives a deferred fast response's body to every reader the platform has", async () => {
    for (const name of FAST_BODY_READERS) {
      if (!(name in Response.prototype) || name === "formData") continue;
      const response = fastResponse('"hello"', 200, { "content-type": "application/json" }, [], true);
      expect(getFastPayload(response)?.deferred).toBe(true);
      const text = await readAs(response, name);
      expect(text, name).toBe('"hello"');
    }
  });

  it("parses a deferred fast response's form body by its current content-type", async () => {
    const response = fastResponse("a=1", 200, { "content-type": "text/plain" }, [], true);
    response.headers.set("content-type", "application/x-www-form-urlencoded");
    expect((await response.formData()).get("a")).toBe("1");
  });
});
