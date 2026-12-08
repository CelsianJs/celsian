// @celsian/rpc, Pure fetch-based RPC client proxy

import type { RPCContext } from "./types.js";
import { decode, encode } from "./wire.js";

/** Options for `createRPCClient` -- base URL, custom fetch, and default headers. */
export interface RPCClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  headers?: Record<string, string>;
}

/**
 * Create a type-safe RPC client proxy. Calls `.query()` or `.mutate()` on nested paths.
 *
 * @example
 * ```ts
 * const client = createRPCClient<AppRouter>({ baseUrl: 'http://localhost:3000/_rpc' });
 * const users = await client.users.list.query({ limit: 10 });
 * ```
 */
export function createRPCClient<TRouter>(options: RPCClientOptions = {}): RPCClientProxy<TRouter> {
  const baseUrl = options.baseUrl ?? "http://localhost:3000/_rpc";
  const fetchFn = options.fetch ?? globalThis.fetch;
  const defaultHeaders = options.headers ?? {};

  function createProxy(path: string[] = []): unknown {
    return new Proxy(() => {}, {
      get(_target, prop: string | symbol) {
        if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
        if (prop === "toString") return () => (path.length ? `[RPCClient ${path.join(".")}]` : "[RPCClient]");
        if (prop === "valueOf") return () => undefined;

        if (prop === "query") {
          return async (input?: unknown) => {
            const procedurePath = path.join(".");
            const url = new URL(`${baseUrl}/${procedurePath}`);
            if (input !== undefined) {
              url.searchParams.set("input", JSON.stringify(encode(input)));
            }
            const res = await fetchFn(url.toString(), {
              headers: { ...defaultHeaders },
            });
            return readResult(res);
          };
        }

        if (prop === "mutate") {
          return async (input?: unknown) => {
            const procedurePath = path.join(".");
            const url = `${baseUrl}/${procedurePath}`;
            const res = await fetchFn(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...defaultHeaders,
              },
              body: JSON.stringify(encode(input)),
            });
            return readResult(res);
          };
        }

        return createProxy([...path, prop]);
      },

      apply(_target, _thisArg, args) {
        const procedurePath = path.join(".");
        const input = args[0];
        const url = `${baseUrl}/${procedurePath}`;

        return fetchFn(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...defaultHeaders,
          },
          body: JSON.stringify(encode(input)),
        }).then(readResult);
      },
    });
  }

  return createProxy() as RPCClientProxy<TRouter>;
}

/** The `error` member of an RPC error response. */
interface RPCErrorBody {
  message: string;
  code: string;
  issues?: Array<{ message: string; path?: (string | number)[] }>;
}

/** Parse a response body as JSON, or `undefined` when it is not JSON. */
async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRPCErrorBody(value: unknown): value is RPCErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as RPCErrorBody).message === "string" &&
    typeof (value as RPCErrorBody).code === "string"
  );
}

/**
 * An RPC response's decoded `result`. Throws {@link RPCError} for an RPC error
 * body (with the procedure's code), and for any response that is not an RPC
 * result at all, such as a proxy's 502 page or a 404 from a wrong `baseUrl`
 * (code `HTTP_ERROR`, or `INVALID_RESPONSE` for a 2xx without a result).
 */
async function readResult(res: Response): Promise<unknown> {
  const data = await readJson(res);
  const body = typeof data === "object" && data !== null ? (data as { result?: unknown; error?: unknown }) : undefined;
  if (body !== undefined && isRPCErrorBody(body.error)) throw new RPCError(body.error, res.status);
  if (!res.ok) {
    throw new RPCError(
      {
        message: `RPC request failed with HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`,
        code: "HTTP_ERROR",
      },
      res.status,
    );
  }
  if (body === undefined || !("result" in body)) {
    throw new RPCError(
      {
        message: `RPC response (HTTP ${res.status}) is not an RPC result. Check the client's baseUrl.`,
        code: "INVALID_RESPONSE",
      },
      res.status,
    );
  }
  return decode(body.result);
}

/** Error thrown by the RPC client when a call does not return a result. */
export class RPCError extends Error {
  /** The procedure's error code, or `HTTP_ERROR` / `INVALID_RESPONSE` when the server did not answer as RPC. */
  code: string;
  /** The HTTP status of the response, when there was one. */
  status?: number;
  issues?: Array<{ message: string; path?: (string | number)[] }>;

  constructor(error: RPCErrorBody, status?: number) {
    super(error.message);
    this.name = "RPCError";
    this.code = error.code;
    this.status = status;
    this.issues = error.issues;
  }
}

// ─── Type-level proxy ───

/** True only for `any`, which is the one type assignable to both `1 & T` sides. */
type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * Client type for an untyped router. `createRPCClient<any>()` is a documented
 * escape hatch (JS callers, tests, routers whose type is not imported), but
 * without this branch `any` satisfies every conditional in `RPCClientProxy`
 * at once, so the result was a union of all three branches and no property
 * access on the client compiled at all.
 */
type UntypedRPCClientProxy = {
  query(input?: unknown): Promise<unknown>;
  mutate(input?: unknown): Promise<unknown>;
} & { [key: string]: UntypedRPCClientProxy };

type RPCClientProxy<T> = IsAny<T> extends true ? UntypedRPCClientProxy : RPCRouterProxy<T>;

/**
 * Map a router type to its client surface.
 *
 * `ctx` is matched as {@link RPCContext}, NOT as `unknown`. Handlers are
 * declared `(opts: { input: TInput; ctx: RPCContext }) => ...`, and under
 * `strictFunctionTypes` (on in `tsconfig.base.json`) parameters are checked
 * contravariantly: matching against `ctx: unknown` asked whether `unknown` is
 * assignable to `RPCContext`, which it is not. Every procedure therefore fell
 * through to the `never` branch and a typed client had no callable members at
 * all, which is the exact opposite of the "end-to-end type safety" claim.
 */
type RPCRouterProxy<T> = {
  [K in keyof T]: T[K] extends {
    type: "query";
    handler: (opts: { input: infer I; ctx: RPCContext }) => Promise<infer O>;
  }
    ? { query(input: I): Promise<O> }
    : T[K] extends {
          type: "mutation";
          handler: (opts: { input: infer I; ctx: RPCContext }) => Promise<infer O>;
        }
      ? { mutate(input: I): Promise<O> }
      : T[K] extends Record<string, unknown>
        ? RPCClientProxy<T[K]>
        : never;
};
