// @celsian/core, Type definitions

import type { InferOutput } from "@celsian/schema";

// ─── Route Parameter Extraction (Hono/Elysia-style) ───

/**
 * Extract route parameter names from a route string pattern.
 *
 * Examples:
 *   ExtractRouteParams<'/users/:id'>           → { id: string }
 *   ExtractRouteParams<'/users/:id/posts/:pid'> → { id: string; pid: string }
 *   ExtractRouteParams<'/static/*'>            → { '*': string }
 *   ExtractRouteParams<'/static/*path'>        → { path: string }
 *   ExtractRouteParams<'/no-params'>            → {}
 */
export type ExtractRouteParams<T extends string> = T extends `${string}:${infer Param}/${infer Rest}`
  ? { [K in Param | keyof ExtractRouteParams<`/${Rest}`>]: string }
  : T extends `${string}:${infer Param}`
    ? { [K in Param]: string }
    : T extends `${string}/*${infer Name}`
      ? { [K in Name extends "" ? "*" : Name]: string }
      : T extends "*"
        ? { "*": string }
        : Record<never, never>;

// ─── Hook Types ───

export type HookName =
  | "onRequest"
  | "preParsing"
  | "preValidation"
  | "preHandler"
  | "preSerialization"
  | "onSend"
  | "onResponse"
  | "onError";

export type HookHandler<T = void | Response> = (request: CelsianRequest, reply: CelsianReply) => T | Promise<T>;

export type OnErrorHandler = (
  error: Error,
  request: CelsianRequest,
  reply: CelsianReply,
) => void | Response | Promise<void | Response>;

export type HookFunction = HookHandler<void | Response> | OnErrorHandler;

// ─── Resolved encapsulation scope ───

/**
 * Key under which a route's resolved encapsulation scope is attached to its
 * `onRequest` hook chain.
 *
 * The router builds `InternalRoute` objects itself, so the scope travels on the
 * (context-owned) hook array rather than on the route object. Reading it is a
 * single property access on the hot path.
 */
export const ROUTE_SCOPE: unique symbol = Symbol("celsian.routeScope");

/**
 * Every hook list and decoration map that applies to one route, resolved by
 * walking its encapsulation-context chain from the root down to the context the
 * route was registered in, then appending the route's own options-level hooks.
 *
 * The arrays are mutated in place when the chain changes (a hook added after the
 * route was registered, a plugin registered later), so the router's route object
 * always sees the current chain with no per-request work.
 */
export interface ResolvedScope {
  onRequest: HookHandler[];
  preParsing: HookHandler[];
  preValidation: HookHandler[];
  preHandler: HookHandler[];
  preSerialization: HookHandler[];
  onSend: HookHandler[];
  onResponse: HookHandler[];
  onError: OnErrorHandler[];
  requestDecorations: Map<PropertyKey, unknown>;
  replyDecorations: Map<string, unknown>;
}

/** An `onRequest` hook array carrying its route's resolved scope. See {@link ROUTE_SCOPE}. */
export interface RouteHookChain extends Array<HookHandler> {
  [ROUTE_SCOPE]?: ResolvedScope;
}

// ─── Request / Reply ───

export interface CelsianRequest<TParams = Record<string, string>> extends Request {
  params: TParams;
  query: Record<string, string | string[]>;
  parsedBody: unknown;
  /**
   * Cookies parsed from the request's `Cookie` header, populated lazily on
   * first access. Always present: the app defines it on every request, not a
   * plugin. Declared here so reads are typed rather than falling through to
   * the plugin index signature below and arriving as `unknown`.
   */
  cookies: Record<string, string>;
  /**
   * The client's IP address. By default it is the peer that opened the
   * connection, as the runtime reports it; with `clientIp` set on the app it is
   * read from the header your proxy sets. Client-supplied headers are never
   * consulted otherwise. `undefined` where the runtime exposes no peer address,
   * such as `app.inject()` without `remoteAddress` or an edge runtime whose
   * adapter has none to give.
   */
  ip?: string;
  /** Populated by plugins */
  [key: string]: unknown;
}

export interface CelsianReply {
  /** Allow plugin-added properties */
  [key: string]: unknown;
  status(code: number): CelsianReply;
  /**
   * Set a response header. CR and LF are removed from the value, and spaces and
   * tabs at either end are trimmed. A value with any other control character
   * (HTAB aside), DEL, or a character above U+00FF throws, so the request
   * fails with the app's 500 instead of sending a header no runtime accepts.
   */
  header(key: string, value: string): CelsianReply;
  headers: Record<string, string>;
  statusCode: number;
  send(data: unknown): Response;
  html(content: string): Response;
  json(data: unknown): Response;
  stream(readable: ReadableStream): Response;
  redirect(url: string, code?: number): Response;
  /** Set a cookie on the response */
  cookie(name: string, value: string, options?: import("./cookie.js").CookieOptions): CelsianReply;
  /** Clear a cookie by setting maxAge=0 */
  clearCookie(name: string, options?: import("./cookie.js").CookieOptions): CelsianReply;
  /** Read a file and send it with the correct MIME type. When options.root is set, filePath is resolved relative to root and path traversal is rejected with 403. */
  sendFile(filePath: string, options?: { root?: string }): Promise<Response>;
  /** Send a file as a download with Content-Disposition: attachment */
  download(filePath: string, filename?: string): Promise<Response>;
  /** Has a response already been sent? */
  sent: boolean;

  // ─── Status Code Helpers ───
  notFound(message?: string): Response;
  badRequest(message?: string): Response;
  unauthorized(message?: string): Response;
  forbidden(message?: string): Response;
  conflict(message?: string): Response;
  gone(message?: string): Response;
  tooManyRequests(message?: string): Response;
  internalServerError(message?: string): Response;
  serviceUnavailable(message?: string): Response;
}

// ─── Route Handler ───

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

/**
 * What a route handler may return.
 *
 * A `Response` is sent as-is, `undefined` produces a 204, a string is sent as
 * `text/plain`, and anything else is JSON-serialized. Deliberately permissive so
 * that returning plain data, `app.get('/x', () => ({ message: 'world' }))`, the
 * pattern used throughout the docs, type-checks.
 */
export type RouteResult = Response | void | unknown;

export type RouteHandler = (request: CelsianRequest, reply: CelsianReply) => RouteResult;

/** Route handler with typed params inferred from route string */
export type TypedRouteHandler<TParams = Record<string, string>> = (
  request: CelsianRequest<TParams>,
  reply: CelsianReply,
) => RouteResult;

// ─── Typed Schema Route Support ───

/**
 * Response schemas keyed by status code, with an optional `default` fallback
 * applied to any status without an explicit entry.
 */
export type ResponseSchemaMap = Record<number, unknown> & { default?: unknown };

/**
 * What `schema.response` accepts, in either of its two spellings:
 *
 * - a {@link ResponseSchemaMap}, `{ 200: schema, default: schema }`
 * - a bare schema object, applied to every 2xx response
 *
 * The bare spelling is the one that mirrors `schema.body` and
 * `schema.querystring`, so it has to work. The union is widened to `object`
 * rather than to a structural schema shape because the four supported
 * libraries (Zod, TypeBox, Valibot, Celsian's own `StandardSchema`) share no
 * common property. `object` still rejects primitives, and the two forms are
 * told apart at registration by their own keys, see `resolveResponseSchema`.
 */
export type RouteResponseSchema = ResponseSchemaMap | object;

/** Identifies a registered OpenAPI document handler across copies of core. */
export const OPENAPI_DOCUMENT = Symbol.for("@celsian/core/openapi-document");

/** Declarative documentation only; authentication still requires runtime hooks. */
export interface RouteOpenAPIOptions {
  /** Leave this route out of generated OpenAPI documents. The CORS preflight routes set it. */
  hidden?: boolean;
  description?: string;
  /** Named schemes declared in openapi({ securitySchemes }). [] means no auth. */
  security?: Array<Record<string, string[]>>;
  /**
   * Additional request parameters, e.g. a double-submit CSRF header. Matching
   * (in, name) entries override earlier/inferred fields; schemas replace whole
   * schemas. Unspecified fields are retained, and path parameters stay required.
   */
  parameters?: Array<{
    name: string;
    in: "header" | "query" | "path" | "cookie";
    required?: boolean;
    description?: string;
    schema: Record<string, unknown>;
  }>;
}

/**
 * Resolve the handler's `parsedQuery` type from a `querystring` schema.
 *
 * When no querystring schema is supplied the generic is inferred as `unknown`,
 * in which case the handler keeps the raw string record. Written as
 * `unknown extends TQuery` because that is true only for `unknown`/`any`,
 * `TQuery extends unknown` is true for *every* type and made the typed branch
 * unreachable.
 */
export type InferQuery<TQuery> = unknown extends TQuery ? Record<string, string | string[]> : InferOutput<TQuery>;

/** Infer validated params from their schema, or raw params from the URL. */
export type InferParams<TUrl extends string, TParamsSchema> = TParamsSchema extends undefined | null
  ? ExtractRouteParams<TUrl>
  : InferOutput<TParamsSchema>;

// The direct T reference infers the supplied schema. The default preserves
// callers that explicitly pass only the older body/query type arguments.
type ParamsSchemaOption<T> = T | ([T] extends [undefined] ? unknown : never);

/** Schema options for route registration with type inference */
export interface RouteSchemaOptions<
  TBody = unknown,
  TQuery = unknown,
  TParams = Record<string, string>,
  TParamsSchema = unknown,
> {
  openapi?: RouteOpenAPIOptions;
  schema?: {
    body?: TBody;
    querystring?: TQuery;
    params?: ParamsSchemaOption<TParamsSchema>;
    response?: RouteResponseSchema;
  };
  /**
   * Route handler (Fastify-style options-object signature):
   * `app.post('/x', { schema, handler })`. A trailing handler argument,
   * when provided, takes precedence over this property.
   */
  handler?: TypedSchemaHandler<TParams, InferOutput<TBody>, InferQuery<TQuery>>;
  onRequest?: HookHandler | HookHandler[];
  preHandler?: HookHandler | HookHandler[];
}

/**
 * CelsianRequest with typed parsedBody and parsedQuery inferred from schemas.
 * Extends the base CelsianRequest, used in typed route overloads.
 */
export interface TypedCelsianRequest<
  TParams = Record<string, string>,
  TBody = unknown,
  TQuery = Record<string, string | string[]>,
> extends CelsianRequest<TParams> {
  parsedBody: TBody;
  parsedQuery: TQuery;
}

/** Route handler with typed params, body, and query inferred from schemas */
export type TypedSchemaHandler<
  TParams = Record<string, string>,
  TBody = unknown,
  TQuery = Record<string, string | string[]>,
> = (request: TypedCelsianRequest<TParams, TBody, TQuery>, reply: CelsianReply) => RouteResult;

export interface RouteOptions {
  openapi?: RouteOpenAPIOptions;
  method: RouteMethod | RouteMethod[];
  url: string;
  handler: RouteHandler;
  /** Endpoint type */
  kind?: "serverless" | "hot" | "task";
  /** Schema for validation */
  schema?: {
    body?: unknown;
    querystring?: unknown;
    params?: unknown;
    response?: RouteResponseSchema;
  };
  /** Route-specific hooks */
  onRequest?: HookHandler | HookHandler[];
  preHandler?: HookHandler | HookHandler[];
  preSerialization?: HookHandler | HookHandler[];
  onSend?: HookHandler | HookHandler[];
}

/**
 * Route options with typed schema inference for parsedBody and parsedQuery.
 *
 * `TUrl` is a generic so the url string literal reaches
 * {@link ExtractRouteParams}, exactly as it does for `app.get(url, ...)`.
 * Without it `url` was a plain `string`, there was no literal to extract from,
 * and `app.route({ url: '/users/:id' })` degraded `req.params` to
 * `Record<string, string>` while `app.post('/users/:id')` typed it as
 * `{ id: string }`. Same route, same framework, two different types.
 */
export interface TypedRouteOptions<
  TBody = unknown,
  TQuery = unknown,
  TUrl extends string = string,
  TParams = ExtractRouteParams<TUrl>,
  TParamsSchema = unknown,
> {
  openapi?: RouteOpenAPIOptions;
  method: RouteMethod | RouteMethod[];
  url: TUrl;
  handler: TypedSchemaHandler<TParams, InferOutput<TBody>, InferQuery<TQuery>>;
  /** Endpoint type */
  kind?: "serverless" | "hot" | "task";
  /** Schema for validation */
  schema?: {
    body?: TBody;
    querystring?: TQuery;
    params?: ParamsSchemaOption<TParamsSchema>;
    response?: RouteResponseSchema;
  };
  /** Route-specific hooks */
  onRequest?: HookHandler | HookHandler[];
  preHandler?: HookHandler | HookHandler[];
  preSerialization?: HookHandler | HookHandler[];
  onSend?: HookHandler | HookHandler[];
}

export interface RouteMatch {
  handler: RouteHandler;
  params: Record<string, string>;
  route: InternalRoute;
}

export interface InternalRoute {
  openapi?: RouteOpenAPIOptions;
  method: RouteMethod;
  url: string;
  handler: RouteHandler;
  kind: "serverless" | "hot" | "task";
  schema?: RouteOptions["schema"];
  hooks: RouteHooks;
}

export interface RouteHooks {
  /** Carries the route's {@link ResolvedScope}, see {@link ROUTE_SCOPE}. */
  onRequest: RouteHookChain;
  preHandler: HookHandler[];
  preSerialization: HookHandler[];
  onSend: HookHandler[];
}

// ─── Plugin ───

export type PluginFunction = (app: PluginContext, options: Record<string, unknown>) => void | Promise<void>;

export interface PluginOptions {
  /**
   * Mount the plugin under this path. A prefixed plugin is encapsulated: its
   * hooks and decorations apply only to routes inside the prefix. Only a prefix
   * scopes a plugin.
   */
  prefix?: string;
  /**
   * Without a prefix a plugin is app-wide either way: its hooks apply to every
   * route in the scope it was registered into, including routes added later.
   * `false` runs the plugin directly in that scope and says so explicitly; it
   * cannot be combined with `prefix` (register() throws). `true`, the default,
   * does not scope an unprefixed plugin.
   */
  encapsulate?: boolean;
}

export interface PluginContext {
  register(plugin: PluginFunction, options?: PluginOptions): Promise<void>;
  // Typed overload first: overload resolution picks the first match, and the
  // untyped RouteOptions signature would otherwise erase schema inference.
  route<TBody, TQuery, TUrl extends string, TParamsSchema = undefined>(
    options: TypedRouteOptions<TBody, TQuery, TUrl, InferParams<TUrl, TParamsSchema>, TParamsSchema>,
  ): void;
  route(options: RouteOptions): void;

  // Overloaded: (path, handler) for backwards compat, (path, options, handler) for typed schemas
  get<T extends string>(url: T, handler: TypedRouteHandler<ExtractRouteParams<T>>): void;
  get<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema>,
    handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>,
  ): void;
  get<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema> & {
      handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>;
    },
  ): void;

  post<T extends string>(url: T, handler: TypedRouteHandler<ExtractRouteParams<T>>): void;
  post<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema>,
    handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>,
  ): void;
  post<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema> & {
      handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>;
    },
  ): void;

  put<T extends string>(url: T, handler: TypedRouteHandler<ExtractRouteParams<T>>): void;
  put<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema>,
    handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>,
  ): void;
  put<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema> & {
      handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>;
    },
  ): void;

  patch<T extends string>(url: T, handler: TypedRouteHandler<ExtractRouteParams<T>>): void;
  patch<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema>,
    handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>,
  ): void;
  patch<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema> & {
      handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>;
    },
  ): void;

  delete<T extends string>(url: T, handler: TypedRouteHandler<ExtractRouteParams<T>>): void;
  delete<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema>,
    handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>,
  ): void;
  delete<T extends string, TBody, TQuery, TParamsSchema = undefined>(
    url: T,
    options: RouteSchemaOptions<TBody, TQuery, InferParams<T, TParamsSchema>, TParamsSchema> & {
      handler: TypedSchemaHandler<InferParams<T, TParamsSchema>, InferOutput<TBody>, InferQuery<TQuery>>;
    },
  ): void;

  addHook(name: "onRequest", handler: HookHandler): void;
  addHook(name: "preParsing", handler: HookHandler): void;
  addHook(name: "preValidation", handler: HookHandler): void;
  addHook(name: "preHandler", handler: HookHandler): void;
  addHook(name: "preSerialization", handler: HookHandler): void;
  addHook(name: "onSend", handler: HookHandler): void;
  addHook(name: "onResponse", handler: HookHandler): void;
  addHook(name: "onError", handler: OnErrorHandler): void;
  addHook(name: HookName, handler: HookHandler | OnErrorHandler): void;

  decorate(name: string, value: unknown): void;
  /** Decorate requests in this plugin scope, or every request in the current app with `scope: "app"`. */
  decorateRequest(name: PropertyKey, value: unknown, options?: { scope?: "plugin" | "app" }): void;
  /**
   * Read back a request decoration set on this plugin scope, or on the app root
   * with `scope: "app"`. Returns `undefined` when it was never set.
   *
   * Needed by plugins that must be aware of their own prior registrations, e.g.
   * a multi-realm auth plugin that has to refuse to guess which realm an
   * unbound guard belongs to. Without a read there is no way to distinguish
   * "one realm" from "several", and last-writer-wins fails OPEN.
   */
  getRequestDecoration(name: PropertyKey, options?: { scope?: "plugin" | "app" }): unknown;
  decorateReply(name: string, value: unknown): void;

  /** Return all registered routes (collected from the router). */
  getRoutes(): InternalRoute[];
}

// ─── App Config ───

export interface RouteManifestEntry {
  method: RouteMethod;
  url: string;
  kind: "serverless" | "hot" | "task";
}

/** Where `request.ip` is read from when a proxy sits in front of the app. See `CelsianAppOptions.clientIp`. */
export interface ClientIpOptions {
  /**
   * The header your proxy sets to the client's address, e.g. `"fly-client-ip"`,
   * `"cf-connecting-ip"`, `"x-real-ip"` or `"x-forwarded-for"`. Case-insensitive.
   */
  header: string;
  /**
   * For a comma-separated header such as X-Forwarded-For: which entry to use,
   * counting from the right, the end each proxy appends to. `1` (the default)
   * is the last entry, written by the proxy nearest the app. Set it to the
   * number of proxies you run; everything further left was written by the
   * client.
   */
  hops?: number;
}

export interface CelsianAppOptions {
  /** Base prefix for all routes */
  prefix?: string;
  /**
   * Trust `x-forwarded-proto`, and `x-forwarded-host` for hosts listed in
   * `trustedHosts`. Does not affect `request.ip`; see `clientIp` for that.
   */
  trustProxy?: boolean;
  /**
   * Read `request.ip` from a header a proxy you run sets, instead of the
   * connection's peer address (which, behind a proxy, is the proxy).
   *
   * Only set this when every request reaches the app through that proxy and the
   * proxy overwrites the header: a client that can reach the app directly can
   * send any value it likes. When the header is missing, or the chain is shorter
   * than `hops`, or the entry is not an IP address, `request.ip` falls back to
   * the peer address. Unset (the default), no request header is consulted.
   *
   * @example
   * createApp({ clientIp: { header: 'fly-client-ip' } })
   * createApp({ clientIp: { header: 'x-forwarded-for', hops: 2 } })
   */
  clientIp?: ClientIpOptions;
  /**
   * Allowlist of host values that may be honored from the `x-forwarded-host`
   * header when `trustProxy` is enabled. If unset, `x-forwarded-host` is
   * ignored and the real `Host` header is always used (prevents host-header
   * injection). Match values exactly, including any non-default port
   * (e.g. `"example.com"`, `"example.com:8443"`). `x-forwarded-proto` is
   * always honored when `trustProxy` is enabled.
   */
  trustedHosts?: string[];
  /**
   * How the router treats request paths: `ignoreTrailingSlash` (default
   * `true`, `/users/` matches `/users`) and `strictParams` (default `false`;
   * `true` answers 400 `INVALID_PATH_PARAM` for a param that decodes to a
   * value containing `/`, `\` or NUL).
   *
   * @example
   * createApp({ router: { ignoreTrailingSlash: false, strictParams: true } })
   */
  router?: import("./router.js").RouterOptions;
  /** Enable structured logging. true = default logger, or pass Logger instance */
  logger?: boolean | import("./logger.js").Logger;
  /**
   * Max bytes read by built-in and registered body parsers (default: 1 MiB).
   * Set to 0 to disable. Application code reading other media types must enforce its own limit.
   */
  bodyLimit?: number;
  /** Per-request timeout in ms (default: 30000). Set to 0 to disable. */
  requestTimeout?: number;
  /**
   * Validate outgoing responses against a route's `schema.response` (default: true).
   * Only routes that declare response schemas are affected. A mismatch produces a
   * generic 500 and is logged server-side. Set to `false` to skip the check.
   */
  validateResponses?: boolean;
}
