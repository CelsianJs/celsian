// @celsian/core, CelsianApp: hook-based server with plugin encapsulation

import { coerceToSchema, fromSchema, type InferOutput, type StandardSchema } from "@celsian/schema";
import { parseBody } from "./body-parser.js";
import { EncapsulationContext, type ScopeRegistry } from "./context.js";
import { type CronJob, CronScheduler } from "./cron.js";
import { handleError as handleErrorFn, reportHookError } from "./error-handler.js";
import { assertPlugin, CelsianError, HttpError, ValidationError, wrapNonError } from "./errors.js";
import { defersResponseBody, fastResponse, getFastPayload, peekHeaders } from "./fast-response.js";
import { isThenable, runHooks, runHooksFireAndForget, runHooksSyncFirst, runOnSendHooksSyncFirst } from "./hooks.js";
import { createInject, type InjectOptions } from "./inject.js";
import { createLogger, generateRequestId, type Logger } from "./logger.js";
import { contentTypeParserKey, isJsonMediaType, mediaTypeEssence } from "./media-type.js";
import { MemoryQueue, type QueueBackend } from "./queue.js";
import { createReply, replyCookies, replyDefersBody, replySentResponse } from "./reply.js";
import {
  applyForwardedAuthority,
  buildRequest,
  buildRequestFast,
  type DeferredSignal,
  deferTimeoutSignal,
  type ForwardedTrustOptions,
  LAZY_COOKIES,
  remoteAddressFromServeContext,
  resolveClientIp,
  setRemoteAddress,
} from "./request.js";
import { mergeReplyIntoResponse } from "./response-merge.js";
import { resolveResponseSchema } from "./response-schema.js";
import { Router } from "./router.js";
import { createEnqueue, type TaskDefinition, TaskRegistry, TaskWorker, type TaskWorkerOptions } from "./task.js";
import { TimeoutQueue } from "./timeout-queue.js";
import {
  type CelsianAppOptions,
  type CelsianReply,
  type CelsianRequest,
  type ExtractRouteParams,
  type HookHandler,
  type HookName,
  type InferParams,
  type InferQuery,
  type InternalRoute,
  type OnErrorHandler,
  OPENAPI_DOCUMENT,
  type PluginContext,
  type PluginFunction,
  type PluginOptions,
  type ResolvedScope,
  ROUTE_SCOPE,
  type RouteHandler,
  type RouteManifestEntry,
  type RouteMatch,
  type RouteMethod,
  type RouteOptions,
  type RouteSchemaOptions,
  type TypedRouteHandler,
  type TypedRouteOptions,
  type TypedSchemaHandler,
} from "./types.js";
import { type WSHandler, WSRegistry } from "./websocket.js";

/** Shared decoder for response bodies that were serialized as bytes. */
const RESPONSE_DECODER = new TextDecoder();

/**
 * True when `prefix` scopes `pathname`: an exact match, or a path-segment
 * prefix. `/api` covers `/api` and `/api/chat`, but not `/apix`.
 */
function prefixCoversPath(prefix: string, pathname: string): boolean {
  if (prefix === "" || prefix === "/") return true;
  const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * The answer to HEAD: `response`'s status and headers, no body. The body the
 * route built is cancelled rather than dropped. Nobody else will read it, and
 * a stream left unread keeps its producer running: an SSE channel stayed open
 * for good, never ran `onClose`, queued every later frame and stayed in its
 * hub. A fast response's body is already-serialized bytes, so it is skipped.
 */
function headResponse(response: Response): Response {
  if (getFastPayload(response) === undefined) {
    const body = response.body;
    if (body !== null && !body.locked) void body.cancel().catch(() => {});
  }
  return new Response(null, { status: response.status, headers: response.headers });
}

/**
 * Run one early-exit hook phase (onRequest, preParsing, preValidation,
 * preHandler): the response a hook answered with, merged with the reply, or
 * null to continue. Synchronous while the hooks are (see runHooksSyncFirst).
 */
function hookPhase(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
): Response | null | Promise<Response | null> {
  if (hooks.length === 0) return null;
  const answer = runHooksSyncFirst(hooks, request, reply);
  if (answer === null) return null;
  if (answer instanceof Response) return mergeReplyIntoResponse(answer, reply, null);
  return mergeWhenSettled(answer, reply);
}

// Separate from hookPhase on purpose: a closure over `reply` inside hookPhase
// makes V8 allocate a context on every call, hooks or not (about 150 bytes per
// request across the four phases).
async function mergeWhenSettled(answer: Promise<Response | null>, reply: CelsianReply): Promise<Response | null> {
  const response = await answer;
  return response === null ? null : mergeReplyIntoResponse(response, reply, null);
}
/**
 * The main application class. Provides routing, hooks, plugins, task queues, cron,
 * WebSocket, and request handling -- all built on Web Standard APIs.
 *
 * @example
 * ```ts
 * const app = new CelsianApp({ logger: true });
 * app.get('/hello', (req, reply) => reply.json({ hi: true }));
 * ```
 */
export class CelsianApp {
  // Pre-stringified error responses (avoid JSON.stringify on every miss)
  private static readonly NOT_FOUND_BODY = JSON.stringify({ error: "Not Found", statusCode: 404, code: "NOT_FOUND" });
  private static readonly METHOD_NOT_ALLOWED_BODY = JSON.stringify({
    error: "Method Not Allowed",
    statusCode: 405,
    code: "METHOD_NOT_ALLOWED",
  });
  private static readonly RESPONSE_VALIDATION_BODY = JSON.stringify({
    error: "Internal Server Error",
    statusCode: 500,
    code: "RESPONSE_VALIDATION_FAILED",
  });
  private static readonly JSON_CONTENT_TYPE: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
  };

  private readonly router: Router;
  private rootContext: EncapsulationContext;
  private pluginContext: PluginContext;
  /** Shared registry that resolves every route's hook chain from its context chain. */
  private readonly scopes: ScopeRegistry;
  /** Scope of the root context, used by requests that never matched a route. */
  private readonly rootScope: ResolvedScope;
  /** Memoized route-less scopes for contexts consulted by {@link onRequestHooksForPath}. */
  private readonly pathScopes = new Map<EncapsulationContext, ResolvedScope>();
  private pendingPlugins: Promise<void>[] = [];
  private readyPromise: Promise<void> | null = null;
  readonly log: Logger;

  // Task/queue system
  private taskRegistry = new TaskRegistry();
  private _queue: QueueBackend = new MemoryQueue();
  private taskWorker: TaskWorker | null = null;
  private taskWorkerOptions: TaskWorkerOptions = {};

  // Custom handlers
  private notFoundHandler: RouteHandler | null = null;
  private errorHandler: OnErrorHandler | null = null;

  // Custom content-type parsers
  private contentTypeParsers = new Map<string, (request: Request) => Promise<unknown>>();

  // Cron scheduling
  private cronScheduler = new CronScheduler();

  // WebSocket
  readonly wsRegistry = new WSRegistry();

  // Serverless safety warnings (one-time)
  private _enqueuedWithoutWorkerWarned = false;
  private _cronNotStartedWarned = false;

  // Cached options for hot path
  private readonly hasLogger: boolean;
  private readonly cachedBodyLimit: number;
  private readonly cachedRequestTimeout: number;
  private readonly timeouts = new TimeoutQueue<DeferredSignal>();
  private readonly responseValidationEnabled: boolean;

  // True when the user supplied no logger and we fell back to the silent no-op.
  // Safety warnings escalate to console.warn in that case so they stay visible.
  private readonly usingNoopLogger: boolean;

  constructor(private options: CelsianAppOptions = {}) {
    this.router = new Router(options.router);
    this.rootContext = new EncapsulationContext(null, options.prefix ?? "", this.router);
    this.pluginContext = this.rootContext.toPluginContext();
    this.scopes = this.rootContext.scopes;
    this.rootScope = this.rootContext.createContextScope();

    // Cache hot-path options
    this.hasLogger = !!options.logger;
    this.cachedBodyLimit = options.bodyLimit ?? 1_048_576;
    this.cachedRequestTimeout = options.requestTimeout ?? 30_000;
    this.responseValidationEnabled = options.validateResponses !== false;

    const clientIp = options.clientIp;
    if (clientIp !== undefined) {
      // A blank header or a hop count below 1 can never name a client, so every
      // request would silently report the proxy's address instead.
      if (typeof clientIp.header !== "string" || clientIp.header.trim() === "") {
        throw new CelsianError("clientIp.header must name the header your proxy sets, e.g. 'fly-client-ip'.");
      }
      if (clientIp.hops !== undefined && (!Number.isInteger(clientIp.hops) || clientIp.hops < 1)) {
        throw new CelsianError(`clientIp.hops must be an integer >= 1, got ${String(clientIp.hops)}.`);
      }
    }

    // Logger setup
    this.usingNoopLogger = !options.logger;
    if (options.logger === true) {
      this.log = createLogger();
    } else if (options.logger && typeof options.logger === "object") {
      this.log = options.logger;
    } else {
      // Silent no-op logger
      const noop = () => {};
      this.log = {
        level: "info" as const,
        trace: noop,
        debug: noop,
        info: noop,
        warn: noop,
        error: noop,
        fatal: noop,
        child: () => this.log,
      };
    }
  }

  // ─── Registration (delegate to plugin context) ───

  /** Register a plugin with optional prefix and encapsulation settings. */
  async register(plugin: PluginFunction, options?: PluginOptions): Promise<void> {
    assertPlugin(plugin);
    const before = new Set(this.rootContext.collectAllDecorations().keys());
    const p = this.pluginContext.register(plugin, options).then(() => {
      // Sync new decorations from plugin context and all child contexts to app instance.
      // This ensures decorations from encapsulated plugins (e.g. jwt) are accessible
      // on the app instance even without { encapsulate: false }.
      for (const [name, value] of this.rootContext.collectAllDecorations()) {
        if (!before.has(name) && !(name in this)) {
          Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true });
        }
      }
    });
    this.pendingPlugins.push(p);
    return p;
  }

  /**
   * Register a route with full options (method, url, schema, hooks, handler).
   *
   * The typed overload is declared first so a `schema` actually reaches the
   * handler: overload resolution picks the first match, and the untyped
   * `RouteOptions` signature would otherwise always win and erase the inference.
   */
  route<TBody, TQuery, TUrl extends string, TParamsSchema = undefined>(
    options: TypedRouteOptions<TBody, TQuery, TUrl, InferParams<TUrl, TParamsSchema>, TParamsSchema>,
  ): void;
  route(options: RouteOptions): void;
  route(options: RouteOptions | TypedRouteOptions): void {
    this.pluginContext.route(options as RouteOptions);
  }

  // Overloaded route methods: (path, handler) and (path, options, handler)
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
  get<T extends string>(
    url: T,
    handlerOrOpts: TypedRouteHandler<ExtractRouteParams<T>> | RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    if (typeof handlerOrOpts === "function") {
      this.pluginContext.get(url, handlerOrOpts);
    } else {
      this._routeWithSchema("GET", url, handlerOrOpts, handler);
    }
  }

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
  post<T extends string>(
    url: T,
    handlerOrOpts: TypedRouteHandler<ExtractRouteParams<T>> | RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    if (typeof handlerOrOpts === "function") {
      this.pluginContext.post(url, handlerOrOpts);
    } else {
      this._routeWithSchema("POST", url, handlerOrOpts, handler);
    }
  }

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
  put<T extends string>(
    url: T,
    handlerOrOpts: TypedRouteHandler<ExtractRouteParams<T>> | RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    if (typeof handlerOrOpts === "function") {
      this.pluginContext.put(url, handlerOrOpts);
    } else {
      this._routeWithSchema("PUT", url, handlerOrOpts, handler);
    }
  }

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
  patch<T extends string>(
    url: T,
    handlerOrOpts: TypedRouteHandler<ExtractRouteParams<T>> | RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    if (typeof handlerOrOpts === "function") {
      this.pluginContext.patch(url, handlerOrOpts);
    } else {
      this._routeWithSchema("PATCH", url, handlerOrOpts, handler);
    }
  }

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
  delete<T extends string>(
    url: T,
    handlerOrOpts: TypedRouteHandler<ExtractRouteParams<T>> | RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    if (typeof handlerOrOpts === "function") {
      this.pluginContext.delete(url, handlerOrOpts);
    } else {
      this._routeWithSchema("DELETE", url, handlerOrOpts, handler);
    }
  }

  /** Internal: register a route with schema options from the typed overload */
  private _routeWithSchema(
    method: import("./types.js").RouteMethod,
    url: string,
    opts: RouteSchemaOptions,
    handler?: TypedSchemaHandler,
  ): void {
    // Fastify-style options-object signature: app.post(url, { schema, handler }).
    // A trailing handler argument takes precedence over opts.handler.
    const resolvedHandler = handler ?? opts.handler;
    if (typeof resolvedHandler !== "function") {
      throw new CelsianError(
        `Route ${method} ${url} has no handler. Pass it as the last argument, app.${method.toLowerCase()}(url, opts, handler), or as opts.handler.`,
      );
    }
    this.pluginContext.route({
      method,
      url,
      // Safe cast: at runtime, the request object will have parsedBody/parsedQuery
      // populated by validateRequest before the handler is called
      handler: resolvedHandler as RouteHandler,
      schema: opts.schema,
      openapi: opts.openapi,
      onRequest: opts.onRequest,
      preHandler: opts.preHandler,
    });
  }

  /** Add a lifecycle hook (onRequest, preHandler, onSend, onError, etc.). */
  addHook(name: "onError", handler: OnErrorHandler): void;
  addHook(name: Exclude<HookName, "onError">, handler: HookHandler): void;
  addHook(name: HookName, handler: HookHandler | OnErrorHandler): void {
    this.pluginContext.addHook(name, handler as HookHandler);
  }

  /** Add a named property to the app instance, accessible from all routes and plugins. */
  decorate(name: string, value: unknown): void {
    this.pluginContext.decorate(name, value);
    Object.defineProperty(this, name, { value, writable: true, configurable: true, enumerable: true });
  }

  getDecoration(name: string): unknown {
    return this.rootContext.collectAllDecorations().get(name);
  }

  /**
   * The `onRequest` chain that gates a connection upgrade (WebSocket) at `pathname`.
   *
   * An upgrade never matches a route, so the chain is resolved from the
   * encapsulation tree instead: the app's own `addHook('onRequest', ...)` hooks,
   * plus every hook contributed by a plugin whose scope covers `pathname`. That
   * covers both registration forms:
   *
   * - `app.register(plugin)` -- transparent, applies app-wide, already folded
   *   into the root scope;
   * - `app.register(plugin, { prefix: '/api' })` -- encapsulated, so its hooks
   *   live in a child scope the root scope cannot see, so they are collected
   *   by path. Without that, an auth plugin under `/api` would not gate
   *   `ws://host/api/chat`.
   *
   * Omitting `pathname` keeps the old root-only behaviour, for callers that
   * cannot say where the upgrade is aimed.
   */
  getUpgradeHooks(pathname?: string): HookHandler[] {
    if (this.scopes.dirty) this.scopes.flush();
    if (pathname === undefined) return this.rootScope.onRequest;
    return this.onRequestHooksForPath(pathname);
  }

  /**
   * Every `onRequest` hook whose scope covers `pathname`, root-first and
   * de-duplicated by identity.
   *
   * Union rather than a single best-matching scope: two sibling plugins can be
   * registered under the same prefix, and a gate that guessed between them
   * would fail *open* on the one it did not pick. For an unrouted request the
   * conservative answer is to run every guard that could apply.
   */
  private onRequestHooksForPath(pathname: string): HookHandler[] {
    const matched: EncapsulationContext[] = [];
    const visit = (ctx: EncapsulationContext): void => {
      for (const child of ctx.children) {
        // A transparent child adds no prefix of its own, so it is in scope
        // exactly when its parent is, and its hooks are already folded into the
        // parent's resolved scope. Descend anyway: it may have prefixed children.
        if (child.transparent) {
          visit(child);
          continue;
        }
        if (!prefixCoversPath(child.prefix, pathname)) continue;
        matched.push(child);
        visit(child);
      }
    };
    visit(this.rootContext);

    if (matched.length === 0) return this.rootScope.onRequest;

    const hooks: HookHandler[] = [...this.rootScope.onRequest];
    const seen = new Set<HookHandler>(hooks);
    for (const ctx of matched) {
      for (const hook of this.contextScope(ctx).onRequest) {
        if (seen.has(hook)) continue;
        seen.add(hook);
        hooks.push(hook);
      }
    }
    return hooks;
  }

  /**
   * A resolved scope for a context that owns no route of its own, memoized per
   * context. `createContextScope()` registers a binding with the shared
   * registry, so the scope is kept current by the same flush that maintains
   * every route's chain, and creating one per context (not per path) keeps the
   * registry bounded.
   */
  private contextScope(ctx: EncapsulationContext): ResolvedScope {
    let scope = this.pathScopes.get(ctx);
    if (scope === undefined) {
      scope = ctx.createContextScope();
      this.pathScopes.set(ctx, scope);
      this.scopes.flush();
    }
    return scope;
  }

  /**
   * Every `onRequest` hook guarding the routes registered at `pathname`,
   * de-duplicated by identity. Used by the 405 branch, which discloses the set
   * of methods a path accepts and so must be gated by the same hooks the routes
   * themselves are.
   */
  private routeScopeHooks(pathname: string, methods: readonly RouteMethod[]): HookHandler[] {
    const hooks: HookHandler[] = [];
    const seen = new Set<HookHandler>();
    for (const method of methods) {
      let scope: ResolvedScope | undefined;
      try {
        scope = this.router.match(method, pathname)?.route.hooks.onRequest[ROUTE_SCOPE];
      } catch {
        // Malformed URI in a param segment: no scope to contribute.
        continue;
      }
      if (scope === undefined) continue;
      for (const hook of scope.onRequest) {
        if (seen.has(hook)) continue;
        seen.add(hook);
        hooks.push(hook);
      }
    }
    return hooks.length === 0 ? this.rootScope.onRequest : hooks;
  }

  /**
   * How far this app trusts `x-forwarded-*` headers. Read by the WebSocket
   * upgrade gate so a handshake resolves the client's host exactly as an HTTP
   * request does.
   */
  getForwardedTrust(): ForwardedTrustOptions {
    return {
      trustProxy: this.options.trustProxy,
      trustedHosts: this.options.trustedHosts,
      clientIp: this.options.clientIp,
    };
  }

  /**
   * True when the app was created with a real logger (`logger: true` or a
   * logger object) rather than falling back to the silent no-op.
   *
   * `serve()` uses this to decide whether printing a human-readable startup line
   * would corrupt a JSON log stream.
   */
  hasStructuredLogger(): boolean {
    return !this.usingNoopLogger;
  }

  /** Add a named property to every incoming CelsianRequest. */
  decorateRequest(name: PropertyKey, value: unknown): void {
    this.pluginContext.decorateRequest(name, value);
  }

  /** Add a named property to every CelsianReply. */
  decorateReply(name: string, value: unknown): void {
    this.pluginContext.decorateReply(name, value);
  }

  /** Set a custom handler for 404 responses. */
  setNotFoundHandler(handler: RouteHandler): void {
    this.notFoundHandler = handler;
  }

  /** Set a custom error handler. Returning void defers to onError hooks and the default handler. */
  setErrorHandler(handler: OnErrorHandler): void {
    this.errorHandler = handler;
  }

  // ─── Content-Type Parsers ───

  /**
   * Register a custom body parser for a media type. Matching ignores case in
   * the type/subtype and preserves the spelling and case of parameter text.
   * Qualified registrations win over unqualified ones. An exact qualified
   * match wins first, then a qualified prefix ending at a parameter boundary.
   * Unqualified registrations match by type/subtype prefix in registration order.
   *
   * The app's `bodyLimit` is enforced for custom parsers: the body is pre-read
   * through a capped reader (the request is rejected with a 413 HttpError when
   * the limit is exceeded), and the parser receives a Request whose body methods
   * (`text()`, `json()`, `arrayBuffer()`, ...) operate on the already-bounded
   * bytes. Set `bodyLimit: 0` on the app to disable the cap.
   */
  addContentTypeParser(contentType: string, parser: (request: Request) => Promise<unknown>): void {
    this.contentTypeParsers.set(contentTypeParserKey(contentType), parser);
  }

  // ─── Task System ───

  /**
   * Register a background task definition.
   *
   * @example
   * ```ts
   * app.task({ name: 'email', handler: async (input) => sendEmail(input), retries: 3 });
   * ```
   */
  task<TInput = unknown>(definition: TaskDefinition<TInput>): void {
    this.taskRegistry.register(definition);
  }

  /**
   * Serverless-safety warning: must stay visible even with the default no-op
   * logger (silent task loss on Lambda otherwise). Falls back to console.warn
   * only when the user supplied no logger; a user-provided logger is respected.
   */
  private safetyWarn(message: string): void {
    this.log.warn(message);
    if (this.usingNoopLogger) {
      console.warn(`[celsian] ${message}`);
    }
  }

  /** Enqueue a background task by name. Returns the task ID. */
  async enqueue(taskName: string, input: unknown): Promise<string> {
    if (!this.taskWorker && !this._enqueuedWithoutWorkerWarned) {
      this.safetyWarn(
        `Task '${taskName}' enqueued but no worker is running. Call app.startWorker() or use serve() to process background tasks.`,
      );
      this._enqueuedWithoutWorkerWarned = true;
    }
    return createEnqueue(this._queue, this.taskRegistry)(taskName, input);
  }

  set queue(backend: QueueBackend) {
    this._queue = backend;
  }

  get queue(): QueueBackend {
    return this._queue;
  }

  /** Configure task worker concurrency and poll interval. */
  setTaskWorkerOptions(options: TaskWorkerOptions): void {
    this.taskWorkerOptions = options;
  }

  /** Start the background task worker (idempotent). */
  startWorker(): void {
    if (this.taskWorker) return;
    this.taskWorker = new TaskWorker(this.taskRegistry, this._queue, this.log, this.taskWorkerOptions);
    this.taskWorker.start();
  }

  /** Stop the task worker and wait for in-flight jobs to finish. */
  async stopWorker(): Promise<void> {
    if (this.taskWorker) {
      await this.taskWorker.stop();
      this.taskWorker = null;
    }
  }

  // ─── Cron ───

  /**
   * Register a cron job with a 5-field unix cron expression.
   *
   * Unix semantics, including the day-field rule: when the day-of-month and
   * day-of-week fields are both restricted, the job runs when EITHER matches.
   * `0 0 13 * 5` is "midnight on the 13th of every month, and every Friday".
   *
   * @example
   * ```ts
   * app.cron('cleanup', '0 3 * * *', async () => { await db.deleteExpired(); });
   * ```
   */
  cron(name: string, schedule: string, handler: () => Promise<void> | void): void {
    this.cronScheduler.add({ name, schedule, handler });
  }

  /** Start the cron scheduler (called automatically by `serve()`). */
  startCron(): void {
    this.cronScheduler.start();
  }

  /** Stop the cron scheduler. */
  stopCron(): void {
    this.cronScheduler.stop();
  }

  /** Return all registered cron job definitions. */
  getCronJobs(): CronJob[] {
    return this.cronScheduler.getJobs();
  }

  // ─── WebSocket ───

  /**
   * Register a WebSocket handler on a path.
   *
   * @example
   * ```ts
   * app.ws('/chat', { open(ws) { ws.send('welcome'); }, message(ws, data) { ... } });
   * ```
   */
  ws(path: string, handler: WSHandler): void {
    this.wsRegistry.register(path, handler);
  }

  /** Broadcast a message to all WebSocket connections on a path. */
  wsBroadcast(path: string, data: string | ArrayBuffer, exclude?: string): void {
    this.wsRegistry.broadcast(path, data, exclude);
  }

  // ─── Health Check ───

  /** Register `/health` and `/ready` endpoints with an optional liveness check. */
  health(options: { path?: string; readyPath?: string; check?: () => Promise<boolean> | boolean } = {}): void {
    const healthPath = options.path ?? "/health";
    const readyPath = options.readyPath ?? "/ready";
    const check = options.check;

    this.get(healthPath, async (_req, reply) => {
      if (check) {
        const ok = await check();
        if (!ok) return reply.status(503).json({ status: "unhealthy" });
      }
      return reply.json({ status: "ok", timestamp: new Date().toISOString() });
    });

    this.get(readyPath, async (_req, reply) => {
      try {
        await this.ready();
        return reply.json({ status: "ready" });
      } catch {
        return reply.status(503).json({ status: "not ready" });
      }
    });
  }

  // ─── Lifecycle ───

  /** Wait for all pending plugin registrations to complete. */
  async ready(): Promise<void> {
    if (!this.readyPromise && this.pendingPlugins.length > 0) {
      const pending = this.pendingPlugins;
      this.pendingPlugins = [];
      this.readyPromise = Promise.all(pending).then(() => {
        this.readyPromise = null;
      });
    }
    if (this.readyPromise) await this.readyPromise;
  }

  // ─── Test Injection ───

  /**
   * Send a synthetic request without starting a server (for testing).
   *
   * @example
   * ```ts
   * const res = await app.inject({ method: 'GET', url: '/hello' });
   * ```
   */
  async inject(options: InjectOptions): Promise<Response> {
    return createInject(this)(options);
  }

  // ─── Request Handling ───

  /** Handle an incoming Web Standard Request and return a Response. */
  async handle(request: Request): Promise<Response> {
    // Ensure all registered plugins are loaded before handling
    // Skip the async call entirely when no pending plugins and no active ready promise
    if (this.pendingPlugins.length > 0 || this.readyPromise !== null) {
      await this.ready();
    }

    // Resolve every route's hook chain and decorations from its encapsulation
    // context chain. Only runs when something changed since the last request.
    if (this.scopes.dirty) this.scopes.flush();

    // Serverless safety: warn once if cron jobs registered but scheduler not started
    if (!this._cronNotStartedWarned && this.cronScheduler.getJobs().length > 0 && !this.cronScheduler.isRunning) {
      const count = this.cronScheduler.getJobs().length;
      this.safetyWarn(
        `${count} cron job(s) registered but scheduler not started. In serverless environments, use platform-native cron (Vercel Cron Jobs, AWS EventBridge, CF Cron Triggers) instead of app.cron().`,
      );
      this._cronNotStartedWarned = true;
    }

    // Fast URL parsing: extract pathname and query with simple string ops
    // Avoids new URL() which validates, normalizes, encodes, etc.
    const rawUrl = request.url;
    const method = request.method as import("./types.js").RouteMethod;

    let pathname: string;
    let queryString: string;
    // Bounds of the authority ("host:port") inside rawUrl, -1 for a relative URL.
    let authorityStart = -1;
    let authorityEnd = -1;

    if (rawUrl.charCodeAt(0) === 47 /* '/' */) {
      // Path-only URL (e.g., "/json" or "/json?q=1")
      const qIdx = rawUrl.indexOf("?");
      if (qIdx === -1) {
        pathname = rawUrl;
        queryString = "";
      } else {
        pathname = rawUrl.substring(0, qIdx);
        queryString = rawUrl.substring(qIdx + 1);
      }
    } else {
      // Full URL (e.g., "http://host:port/path?q=1")
      // Extract pathname with string ops: find 3rd '/' (after "http://host")
      let slashCount = 0;
      let pathStart = -1;
      for (let i = 0; i < rawUrl.length; i++) {
        if (rawUrl.charCodeAt(i) === 47 /* '/' */) {
          slashCount++;
          // The two slashes of "://" bracket the authority: it starts here...
          if (slashCount === 2) authorityStart = i + 1;
          if (slashCount === 3) {
            // ...and ends where the path begins.
            pathStart = i;
            break;
          }
        }
      }
      if (pathStart === -1) {
        // No path component (e.g., "http://host"), default to "/"
        pathname = "/";
        queryString = "";
        // "http://host" or "http://host?q" -- the authority runs to the query.
        const markIdx = rawUrl.search(/[?#]/);
        authorityEnd = markIdx === -1 ? rawUrl.length : markIdx;
      } else {
        authorityEnd = pathStart;
        const qIdx = rawUrl.indexOf("?", pathStart);
        if (qIdx === -1) {
          pathname = rawUrl.substring(pathStart);
          queryString = "";
        } else {
          pathname = rawUrl.substring(pathStart, qIdx);
          queryString = rawUrl.substring(qIdx + 1);
        }
      }
    }

    // CSRF, response cache keys and redirects need the browser-facing URL.
    // When the transport authority already matches, reuse `rawUrl`.
    const effectiveUrl = applyForwardedAuthority(rawUrl, authorityStart, authorityEnd, request.headers, this.options);

    let match: import("./types.js").RouteMatch | null;
    try {
      match = this.router.match(method, pathname);

      // HEAD fallback: try GET handler if no explicit HEAD route
      if (!match && method === "HEAD") {
        match = this.router.match("GET" as import("./types.js").RouteMethod, pathname);
      }
    } catch (matchError) {
      // Malformed URI in a param/wildcard segment (HttpError 400), return a
      // structured error response instead of crashing the request.
      const missContext = await this.createMissContext(request, effectiveUrl);
      const response = await this.handleError(
        wrapNonError(matchError),
        missContext.request,
        missContext.reply,
        this.rootScope,
      );
      return this.finishMiss(
        await this.applyOnSend(response, missContext.request, missContext.reply, this.rootScope.onSend, true),
        missContext,
      );
    }

    if (!match) {
      const missContext = await this.createMissContext(request, effectiveUrl);

      // Distinguish 404 (path not found) from 405 (wrong method)
      const isMethodMismatch = this.router.hasPath(pathname);
      // RFC 9110 makes `Allow` mandatory on a 405. Without it the client is
      // told its method is wrong but never which ones would work, and
      // `docs/errors.md` promised the header while nothing in core ever set it.
      const allowed = isMethodMismatch ? this.router.allowedMethods(pathname) : [];

      // A 405 enumerates the methods a path accepts, so it is a disclosure and
      // has to clear the same gate the path's routes do. Running only the root
      // scope listed `GET, HEAD, PUT, DELETE` for `/admin/users/1` behind an
      // encapsulated auth guard that answered 401 to every real request.
      //
      // A 404 has no route to resolve a scope from, so it takes the same union
      // of every guard covering the path that an unrouted WebSocket upgrade
      // does. Running only the root scope let a custom `setNotFoundHandler`
      // answer `/admin/nonexistent` without the `{ prefix: '/admin' }` guard
      // ever seeing the request, while the identical un-prefixed guard ran.
      const missHooks =
        allowed.length > 0 ? this.routeScopeHooks(pathname, allowed) : this.onRequestHooksForPath(pathname);
      const earlyResponse = await runHooks(missHooks, missContext.request, missContext.reply);
      if (earlyResponse)
        return this.finishMiss(
          await this.applyOnSend(earlyResponse, missContext.request, missContext.reply, this.rootScope.onSend),
          missContext,
        );

      if (isMethodMismatch) {
        const r405 = new Response(CelsianApp.METHOD_NOT_ALLOWED_BODY, {
          status: 405,
          headers:
            allowed.length > 0
              ? { ...CelsianApp.JSON_CONTENT_TYPE, allow: allowed.join(", ") }
              : CelsianApp.JSON_CONTENT_TYPE,
        });
        return this.finishMiss(
          await this.applyOnSend(r405, missContext.request, missContext.reply, this.rootScope.onSend),
          missContext,
        );
      }
      if (this.notFoundHandler) {
        try {
          const result = await this.notFoundHandler(missContext.request, missContext.reply);
          if (result instanceof Response) {
            return this.finishMiss(
              await this.applyOnSend(result, missContext.request, missContext.reply, this.rootScope.onSend),
              missContext,
            );
          }
          const empty = new Response(null, { status: missContext.reply.sent ? missContext.reply.statusCode : 404 });
          return this.finishMiss(
            await this.applyOnSend(empty, missContext.request, missContext.reply, this.rootScope.onSend),
            missContext,
          );
        } catch (error) {
          if (this.hasLogger) {
            this.log.error("notFound handler error", {
              error: error instanceof Error ? error.message : String(error),
            });
          } else {
            console.error("[celsian]", error);
          }
          const r404 = new Response(CelsianApp.NOT_FOUND_BODY, {
            status: 404,
            headers: CelsianApp.JSON_CONTENT_TYPE,
          });
          return this.finishMiss(
            await this.applyOnSend(r404, missContext.request, missContext.reply, this.rootScope.onSend),
            missContext,
          );
        }
      }
      const r404 = new Response(CelsianApp.NOT_FOUND_BODY, {
        status: 404,
        headers: CelsianApp.JSON_CONTENT_TYPE,
      });
      return this.finishMiss(
        await this.applyOnSend(r404, missContext.request, missContext.reply, this.rootScope.onSend),
        missContext,
      );
    }

    // Hooks and decorations that apply to this route, resolved from the chain of
    // encapsulation contexts it was registered in. Attached to the route's own
    // hook array at registration; the fallback covers routes added directly to
    // the router without going through a context.
    const scope = match.route.hooks.onRequest[ROUTE_SCOPE] ?? this.rootScope;

    // Build CelsianRequest with fast query parsing (skip URL object when possible)
    const celsianRequest = buildRequestFast(request, pathname, queryString, match.params, effectiveUrl);
    if (celsianRequest.ip === undefined) celsianRequest.ip = resolveClientIp(request, this.options.clientIp);

    // Apply request decorations (skip loop if none registered). forEach, not
    // for...of: no [key, value] entry array per decoration per request.
    if (scope.requestDecorations.size > 0) {
      scope.requestDecorations.forEach((value, key) => {
        if (!(key in celsianRequest)) {
          (celsianRequest as CelsianRequest & Record<symbol, unknown>)[key] =
            typeof value === "function" ? value() : value;
        }
      });
    }

    // Lazy cookie parsing, from the source Request's headers
    Object.defineProperty(celsianRequest, "cookies", LAZY_COOKIES);

    // Only generate requestId and child logger when logging is enabled
    if (this.hasLogger) {
      const requestId = generateRequestId();
      (celsianRequest as Record<string, unknown>).log = this.log.child({ requestId });
      (celsianRequest as Record<string, unknown>).requestId = requestId;
    }

    // Hand the reply the URL *string* and let it parse lazily, and only if a
    // cookie is actually set. The hot path stays free of a `new URL()` call.
    const reply = createReply(effectiveUrl, request.headers, defersResponseBody(request));

    // Apply reply decorations (skip loop if none registered)
    if (scope.replyDecorations.size > 0) {
      scope.replyDecorations.forEach((value, key) => {
        if (!(key in reply)) {
          (reply as Record<string, unknown>)[key] = typeof value === "function" ? value() : value;
        }
      });
    }

    // Run lifecycle, inline timeout logic to avoid closure allocation
    const timeout = this.cachedRequestTimeout;
    const isHead = method === "HEAD";

    // Auto request logging
    if (this.hasLogger) {
      const requestId = (celsianRequest as Record<string, unknown>).requestId as string;
      const start = performance.now();
      this.log.info("incoming request", { method, url: pathname, requestId });

      try {
        let response = await this.runWithTimeout(celsianRequest, reply, match.route, scope, timeout);
        if (isHead) response = headResponse(response);
        const duration = Math.round(performance.now() - start);
        this.log.info("request completed", { method, url: pathname, statusCode: response.status, duration, requestId });
        return this.finish(response, celsianRequest, reply, scope.onResponse);
      } catch (thrown) {
        const error = wrapNonError(thrown);
        let response = await this.handleError(error, celsianRequest, reply, scope);
        response = await this.applyOnSend(response, celsianRequest, reply, scope.onSend, true);
        if (isHead) response = headResponse(response);
        const duration = Math.round(performance.now() - start);
        this.log.error("request error", {
          method,
          url: pathname,
          statusCode: response.status,
          duration,
          requestId,
          error: error.message,
        });
        return this.finish(response, celsianRequest, reply, scope.onResponse);
      }
    }

    try {
      let response = await this.runWithTimeout(celsianRequest, reply, match.route, scope, timeout);
      if (isHead) response = headResponse(response);
      return this.finish(response, celsianRequest, reply, scope.onResponse);
    } catch (thrown) {
      let response = await this.handleError(wrapNonError(thrown), celsianRequest, reply, scope);
      response = await this.applyOnSend(response, celsianRequest, reply, scope.onSend, true);
      if (isHead) response = headResponse(response);
      return this.finish(response, celsianRequest, reply, scope.onResponse);
    }
  }

  /**
   * `handle` as a standalone fetch handler, for `Bun.serve`, `Deno.serve` and
   * Workers. The runtime's second argument is read for the peer address that
   * becomes `request.ip`: Bun's server (`requestIP()`) or Deno's handler info
   * (`remoteAddr`). Any other second argument is ignored.
   */
  get fetch(): (request: Request, context?: unknown) => Promise<Response> {
    return (request, context) =>
      this.handle(
        context === undefined ? request : setRemoteAddress(request, remoteAddressFromServeContext(request, context)),
      );
  }

  /** Return all registered routes, optionally filtered by deployment kind. */
  getRoutes(filter?: { kind?: "serverless" | "hot" | "task" }): InternalRoute[] {
    const routes = this.router.getAllRoutes();
    if (filter?.kind) {
      return routes.filter((r) => r.kind === filter.kind);
    }
    return routes;
  }

  /**
   * Inspect routing for a normalized pathname without running request hooks or
   * handlers. Like HTTP dispatch, HEAD falls back to GET.
   */
  inspectRoute(method: RouteMethod, pathname: string): { match: RouteMatch | null; allowedMethods: RouteMethod[] } {
    const match =
      this.router.match(method, pathname) ?? (method === "HEAD" ? this.router.match("GET", pathname) : null);
    return { match, allowedMethods: match ? [] : this.router.allowedMethods(pathname) };
  }

  /** Return the document routes registered by the OpenAPI plugin. */
  getOpenAPIRoutes(): InternalRoute[] {
    return this.getRoutes().filter((route) => OPENAPI_DOCUMENT in route.handler);
  }

  /**
   * Export route manifest for deployment tooling.
   * Returns a JSON-serializable array of route metadata grouped by kind.
   */
  getRouteManifest(): { serverless: RouteManifestEntry[]; hot: RouteManifestEntry[]; task: RouteManifestEntry[] } {
    const routes = this.router.getAllRoutes();
    const manifest = {
      serverless: [] as RouteManifestEntry[],
      hot: [] as RouteManifestEntry[],
      task: [] as RouteManifestEntry[],
    };
    for (const r of routes) {
      const bucket = manifest[r.kind as keyof typeof manifest];
      if (bucket) bucket.push({ method: r.method, url: r.url, kind: r.kind });
    }
    return manifest;
  }

  // ─── Internal ───

  /**
   * Run the request lifecycle with an optional timeout.
   */
  private runWithTimeout(
    request: CelsianRequest,
    reply: CelsianReply,
    route: InternalRoute,
    scope: ResolvedScope,
    timeout: number,
  ): Promise<Response> {
    if (timeout <= 0) {
      return this.runLifecycle(request, reply, route, scope);
    }
    // request.signal also aborts when the timeout fires (in addition to the
    // 504) so in-flight work can stop promptly. The timeout must not replace
    // transport cancellation, including after a handler returns a streaming
    // response whose producer retains this signal. For the requests handle()
    // builds, the combined signal is created only if something reads it, and
    // the app's TimeoutQueue times them all with one timer.
    const deferred = deferTimeoutSignal(request);
    if (deferred !== null) {
      deferred.deadline = TimeoutQueue.deadline(timeout);
      return this.timeouts.run(deferred, this.runLifecycle(request, reply, route, scope));
    }
    const fireAbort = this.combineSignalEagerly(request);
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        fireAbort(new HttpError(504, "Gateway Timeout"));
        reject(new HttpError(504, "Gateway Timeout"));
      }, timeout);
      this.runLifecycle(request, reply, route, scope).then(
        (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /** The pre-deferral behaviour, for a request object handle() did not build. */
  private combineSignalEagerly(request: CelsianRequest): (reason: unknown) => void {
    const controller = new AbortController();
    const incomingSignal = request.signal;
    if (typeof AbortSignal.any === "function") {
      (request as Record<string, unknown>).signal = AbortSignal.any([incomingSignal, controller.signal]);
    } else {
      // Node 20.0 and older edge runtimes predate AbortSignal.any(). Each source
      // is a request-local signal, so normal completion is garbage-collectable.
      const abort = () => controller.abort(incomingSignal.reason);
      if (incomingSignal.aborted) abort();
      else {
        incomingSignal.addEventListener("abort", abort, { once: true });
        controller.signal.addEventListener("abort", () => incomingSignal.removeEventListener("abort", abort), {
          once: true,
        });
      }
      (request as Record<string, unknown>).signal = controller.signal;
    }
    return (reason) => controller.abort(reason);
  }

  private async runLifecycle(
    request: CelsianRequest,
    reply: CelsianReply,
    route: InternalRoute,
    scope: ResolvedScope,
  ): Promise<Response> {
    // Each hook phase below answers synchronously while its hooks do, and is
    // awaited only when one returned a promise: an unconditional `await` would
    // cost a microtask per phase on every request.
    let early: Response | null | Promise<Response | null>;

    // 1. onRequest hooks
    early = hookPhase(scope.onRequest, request, reply);
    if (early !== null && !(early instanceof Response)) early = await early;
    if (early !== null) return this.finishOnSend(early, request, reply, scope.onSend);

    // 2. preParsing hooks
    early = hookPhase(scope.preParsing, request, reply);
    if (early !== null && !(early instanceof Response)) early = await early;
    if (early !== null) return this.finishOnSend(early, request, reply, scope.onSend);

    // 3. Body parsing. parseBody() reads nothing for GET and HEAD, so they
    // skip the call and the promise it costs.
    if (request.method !== "GET" && request.method !== "HEAD") await this.parseBody(request);

    // 4. preValidation hooks
    early = hookPhase(scope.preValidation, request, reply);
    if (early !== null && !(early instanceof Response)) early = await early;
    if (early !== null) return this.finishOnSend(early, request, reply, scope.onSend);

    // 5. Schema validation
    if (route.schema) {
      this.validateRequest(request, route.schema);
    }

    // 6. preHandler hooks
    early = hookPhase(scope.preHandler, request, reply);
    if (early !== null && !(early instanceof Response)) early = await early;
    if (early !== null) return this.finishOnSend(early, request, reply, scope.onSend);

    // 7. Handler
    // A handler that answers synchronously is not awaited, which would wrap its
    // result in a promise only to unwrap it.
    let handlerResult: unknown = route.handler(request, reply);
    if (isThenable(handlerResult)) handlerResult = await handlerResult;
    let response: Response;

    if (handlerResult instanceof Response) {
      response = handlerResult;
    } else if (reply.sent) {
      // `reply.json(x)` (or any send helper) called without `return`: the
      // handler still chose the answer, so send it rather than an empty body.
      response = replySentResponse(reply) ?? new Response(null, { status: reply.statusCode });
    } else if (handlerResult !== null && handlerResult !== undefined) {
      // Auto-serialize non-Response return values (strings → text, objects → JSON)
      if (typeof handlerResult === "string") {
        response = fastResponse(
          handlerResult,
          reply.statusCode || 200,
          { "content-type": "text/plain; charset=utf-8", ...reply.headers },
          replyCookies(reply) as string[],
          replyDefersBody(reply),
        );
      } else {
        response = fastResponse(
          JSON.stringify(handlerResult),
          reply.statusCode || 200,
          { "content-type": "application/json; charset=utf-8", ...reply.headers },
          replyCookies(reply) as string[],
          replyDefersBody(reply),
        );
      }
    } else {
      response = new Response(null, { status: 204 });
    }

    // Headers and cookies set on the reply belong on the response however the
    // handler finished. The reply helpers and the serializer above already
    // wrote them, so this only changes a Response the handler built itself.
    response = mergeReplyIntoResponse(response, reply, null);

    // 8. Response schema validation (only for routes that declare schema.response)
    if (route.schema?.response && this.responseValidationEnabled) {
      response = await this.validateResponse(response, handlerResult, route);
    }

    // 9. Run preSerialization hooks and apply their headers and cookies.
    if (scope.preSerialization.length > 0) {
      const pending = runHooksSyncFirst(scope.preSerialization, request, reply);
      if (pending !== null && !(pending instanceof Response)) await pending;
      response = mergeReplyIntoResponse(response, reply, null);
    }

    // 10. onSend hooks, the resolved chain already runs root → plugin → route.
    // They are shown the status that will actually be sent.
    // A hook that throws fails the request like any other lifecycle error:
    // handle() sends the error response, through onSend once more.
    return this.finishOnSend(response, request, reply, scope.onSend);
  }

  /**
   * Run the route's onSend chain against a lifecycle response (normal or early
   * hook short-circuit). Stays synchronous when hooks are empty or synchronous.
   */
  private finishOnSend(
    response: Response,
    request: CelsianRequest,
    reply: CelsianReply,
    onSend: HookHandler[],
  ): Response | Promise<Response> {
    const merged = mergeReplyIntoResponse(response, reply, null);
    reply.statusCode = merged.status;
    if (onSend.length === 0) return merged;
    const shown = { ...reply.headers };
    const pending = runOnSendHooksSyncFirst(onSend, request, reply);
    if (pending === undefined) return mergeReplyIntoResponse(merged, reply, shown);
    return pending.then(() => mergeReplyIntoResponse(merged, reply, shown));
  }

  private async createMissContext(
    request: Request,
    effectiveUrl: string,
  ): Promise<{ request: CelsianRequest; reply: CelsianReply }> {
    const fullUrl = new URL(effectiveUrl, "http://localhost");
    const celsianRequest = buildRequest(request, fullUrl, {});
    if (celsianRequest.ip === undefined) celsianRequest.ip = resolveClientIp(request, this.options.clientIp);
    const reply = createReply(fullUrl, request.headers);
    if (this.rootScope.replyDecorations.size > 0) {
      for (const [key, value] of this.rootScope.replyDecorations) {
        (reply as Record<string, unknown>)[key] = typeof value === "function" ? value() : value;
      }
    }
    return { request: celsianRequest, reply };
  }

  /**
   * Run an already-resolved onSend chain against a response built outside the
   * normal lifecycle: a 404 or 405, or an error response (`isError`). A hook
   * that throws on a normal response turns it into the error response for
   * that error, which the chain then runs on once more. A hook that throws on
   * an error response is logged, and that response is sent as it is.
   */
  private async applyOnSend(
    response: Response,
    request: CelsianRequest,
    reply: CelsianReply,
    hooks: HookHandler[],
    isError = false,
  ): Promise<Response> {
    const merged = mergeReplyIntoResponse(response, reply, null);
    reply.statusCode = merged.status;
    if (hooks.length === 0) return merged;
    const shown = { ...reply.headers };
    try {
      const pending = runOnSendHooksSyncFirst(hooks, request, reply);
      if (pending !== undefined) await pending;
    } catch (thrown) {
      if (isError) {
        reportHookError(this.hasLogger ? this.log : null, "onSend hook error", thrown, request);
        return merged;
      }
      const failed = await this.handleError(wrapNonError(thrown), request, reply, this.rootScope);
      return this.applyOnSend(failed, request, reply, hooks, true);
    }
    return mergeReplyIntoResponse(merged, reply, shown);
  }

  /**
   * Hand the final response to `onResponse`. `reply.statusCode` is set to the
   * status actually sent first: a Response built by a handler, an error handler
   * or an early-returning hook never went through `reply.status()`.
   */
  private finish(response: Response, request: CelsianRequest, reply: CelsianReply, hooks: HookHandler[]): Response {
    reply.statusCode = response.status;
    if (hooks.length > 0) runHooksFireAndForget(hooks, request, reply, this.hasLogger ? this.log : null);
    return response;
  }

  /** {@link finish} for a request that matched no route, which runs the root scope's hooks. */
  private finishMiss(response: Response, context: { request: CelsianRequest; reply: CelsianReply }): Response {
    return this.finish(response, context.request, context.reply, this.rootScope.onResponse);
  }

  private validateRequest(request: CelsianRequest, schema: NonNullable<InternalRoute["schema"]>): void {
    if (schema.body) {
      const bodySchema = adapted(schema.body);
      const result = bodySchema.validate(request.parsedBody);
      if (!result.success) {
        throw new ValidationError(result.issues ?? []);
      }
      request.parsedBody = result.data;
    }

    // Query strings and path params arrive as strings. A JSON Schema (TypeBox)
    // that declares a number, integer or boolean gets them converted first;
    // see coerceToSchema.
    if (schema.querystring) {
      const querySchema = adapted(schema.querystring);
      const result = querySchema.validate(coerceToSchema(request.query, schema.querystring));
      if (!result.success) {
        throw new ValidationError(result.issues ?? []);
      }
      // Write the validated output back to `request.query` too, reading the
      // ergonomic property must never hand back the raw, uncoerced input.
      // `parsedQuery` stays as an alias for the explicitly-typed accessor.
      const validatedQuery = result.data as Record<string, string | string[]>;
      request.query = validatedQuery;
      (request as Record<string, unknown>).parsedQuery = validatedQuery;
    }

    if (schema.params) {
      const paramsSchema = adapted(schema.params);
      const result = paramsSchema.validate(coerceToSchema(request.params, schema.params));
      if (!result.success) {
        throw new ValidationError(result.issues ?? []);
      }
      request.params = result.data as Record<string, string>;
    }
  }

  /**
   * Validate a response against the route's `schema.response` entry for its
   * status code (falling back to a `default` entry).
   *
   * A mismatch is a server bug, not a client one: the caller gets a generic 500
   * and the offending payload is only ever written to the server-side log.
   * Disable with `createApp({ validateResponses: false })`.
   */
  private async validateResponse(response: Response, handlerResult: unknown, route: InternalRoute): Promise<Response> {
    const schemas = route.schema?.response;
    if (!schemas) return response;

    // Accepts both `{ 200: schema }` and a bare schema (2xx only). See
    // `resolveResponseSchema` for why the `default` lookup needs Object.hasOwn.
    const responseSchema = resolveResponseSchema(schemas, response.status);
    if (responseSchema === undefined || responseSchema === null) return response;

    let payload: unknown;
    if (handlerResult !== null && handlerResult !== undefined && !(handlerResult instanceof Response)) {
      // Auto-serialized return value, validate it before it was stringified.
      payload = handlerResult;
    } else {
      // The handler built its own Response (reply.json(...), reply.send(...)).
      if (!isJsonMediaType(mediaTypeEssence(peekHeaders(response).get("content-type")))) return response;

      // Only a body that was already serialized in memory may be read here.
      // `response.clone().json()` looks harmless but it TEES the body stream and
      // drains it to completion, so a live `reply.stream()` of NDJSON or
      // progressive JSON was fully buffered before the client saw its first
      // byte, and an endless stream hung until the request timeout fired a 504.
      // A response carrying a fast payload was built from a string or a byte
      // array, so parsing that payload reads no stream at all.
      const fast = getFastPayload(response);
      if (fast === undefined || fast.body === null) return response;
      try {
        payload = JSON.parse(typeof fast.body === "string" ? fast.body : RESPONSE_DECODER.decode(fast.body));
      } catch {
        // Body is not JSON after all, nothing to check.
        return response;
      }
    }

    const result = fromSchema(responseSchema).validate(payload);
    if (result.success) return response;

    const detail = {
      method: route.method,
      url: route.url,
      statusCode: response.status,
      issues: result.issues ?? [],
    };
    this.log.error("response schema validation failed", detail);
    if (this.usingNoopLogger) {
      console.error("[celsian] response schema validation failed", detail);
    }
    return fastResponse(CelsianApp.RESPONSE_VALIDATION_BODY, 500, CelsianApp.JSON_CONTENT_TYPE);
  }

  private parseBody(request: CelsianRequest): Promise<void> {
    return parseBody(request, this.cachedBodyLimit, this.contentTypeParsers);
  }

  private handleError(
    error: Error,
    request: CelsianRequest,
    reply: CelsianReply,
    scope: ResolvedScope,
  ): Promise<Response> {
    return handleErrorFn(error, request, reply, this.errorHandler, scope.onError, this.hasLogger ? this.log : null);
  }
}

/** The validator for each route schema, built once per schema object. */
const ADAPTED = new WeakMap<object, StandardSchema>();

function adapted(schema: unknown): StandardSchema {
  if (schema === null || typeof schema !== "object") return fromSchema(schema);
  let validator = ADAPTED.get(schema);
  if (validator === undefined) {
    validator = fromSchema(schema);
    ADAPTED.set(schema, validator);
  }
  return validator;
}

/**
 * Create a new CelsianJS application.
 *
 * @example
 * ```ts
 * const app = createApp({ logger: true });
 * app.get('/hello', (req, reply) => reply.json({ message: 'Hello!' }));
 * serve(app, { port: 3000 });
 * ```
 */
export function createApp(options?: CelsianAppOptions): CelsianApp {
  return new CelsianApp(options);
}
