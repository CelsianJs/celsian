// @celsian/core, Server-Sent Events (SSE) support

export interface SSEEvent {
  /** Event type (maps to `event:` field) */
  event?: string;
  /** Event data (maps to `data:` field). Objects are JSON-stringified. */
  data: unknown;
  /** Event ID (maps to `id:` field) */
  id?: string;
  /** Retry interval in ms (maps to `retry:` field) */
  retry?: number;
}

export interface SSEStreamOptions {
  /** Ping interval in ms to keep connection alive (default: 30000) */
  pingInterval?: number;
  /** Custom headers to include */
  headers?: Record<string, string>;
  /** Called when the client disconnects */
  onClose?: () => void;
}

// Module-level singleton, avoids per-channel allocation
const encoder = new TextEncoder();

/**
 * Strip line terminators from a single-line SSE field.
 *
 * `event:` and `id:` are single-line fields per the SSE spec. A CR/LF smuggled
 * into either one lets the value close the frame and forge additional events
 * into the victim's stream, so they are removed rather than trusted.
 */
function sanitizeSSEField(value: string): string {
  return hasLineBreak(value) ? value.replace(/[\r\n]/g, "") : value;
}

function hasLineBreak(value: string): boolean {
  return value.indexOf("\n") !== -1 || value.indexOf("\r") !== -1;
}

/**
 * Format an SSE event into the wire format.
 */
function formatSSEEvent(event: SSEEvent): string {
  let result = "";

  if (event.event) {
    result += `event: ${sanitizeSSEField(event.event)}\n`;
  }

  if (event.id !== undefined) {
    result += `id: ${sanitizeSSEField(String(event.id))}\n`;
  }

  // `retry` is a millisecond count; anything non-numeric would be interpolated
  // straight into the frame, so only finite numbers are emitted.
  if (event.retry !== undefined && Number.isFinite(Number(event.retry))) {
    result += `retry: ${Math.trunc(Number(event.retry))}\n`;
  }

  // EventSource treats LF, CRLF and lone CR as line endings. Prefix every
  // logical line so a CR in application data cannot forge another SSE field.
  const data = typeof event.data === "string" ? event.data : JSON.stringify(event.data);
  if (!hasLineBreak(data)) {
    result += `data: ${data}\n`;
  } else {
    for (const line of data.split(/\r\n|[\r\n]/)) {
      result += `data: ${line}\n`;
    }
  }

  result += "\n"; // Empty line terminates the event
  return result;
}

/**
 * SSE channel, a controller for sending events to a client.
 *
 * Usage in route handlers:
 * ```ts
 * app.get('/events', (req, reply) => {
 *   const channel = createSSEStream(req);
 *   channel.send({ event: 'greeting', data: { message: 'Hello!' } });
 *   // Keep sending events...
 *   return channel.response;
 * });
 * ```
 */
export interface SSEChannel {
  /** Send an SSE event to the client */
  send(event: SSEEvent): void;
  /** Send raw data (shorthand for `send({ data })`) */
  sendData(data: unknown): void;
  /** Close the SSE stream */
  close(): void;
  /** The Response to return from the route handler */
  readonly response: Response;
  /** Whether the stream is still open */
  readonly open: boolean;
  /** Timestamp of last activity (send or creation) */
  readonly lastActivity: number;
}

/**
 * Where a channel's frames go. Until a consumer shows up they wait as strings;
 * a Web reader pulling the body takes them as encoded chunks; serve() on Node
 * can instead claim the body and take them as strings (see claimSSEBody).
 */
const PENDING = 0;
const WEB = 1;
const NODE = 2;

/** What serve() on Node gives a claimed channel: write a frame, end the response. */
export interface SSENodeTarget {
  write(frame: string): void;
  end(): void;
}

const claims = new WeakMap<ReadableStream<Uint8Array>, (target: SSENodeTarget) => (() => void) | undefined>();

/**
 * Let serve() on Node write a channel's frames straight to the response
 * instead of reading its body stream. Succeeds only for an SSE body nobody has
 * read, locked or cancelled. Frames sent so far are written at once (and the
 * response ended if the channel is already closed). Returns the channel's
 * close, for when the client goes away, or undefined to read the body as usual.
 */
export function claimSSEBody(body: ReadableStream<Uint8Array>, target: SSENodeTarget): (() => void) | undefined {
  const claim = claims.get(body);
  return claim === undefined || body.locked ? undefined : claim(target);
}

/**
 * Create an SSE stream for a request.
 */
export function createSSEStream(request: Request, options?: SSEStreamOptions): SSEChannel {
  const pingInterval = options?.pingInterval ?? 30_000;
  const onClose = options?.onClose;
  let isOpen = true;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  let mode = PENDING;
  let pending: string[] = [];
  let cancelled = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let target: SSENodeTarget | undefined;

  function emit(frame: string): void {
    if (mode === PENDING) pending.push(frame);
    else if (mode === WEB) controller.enqueue(encoder.encode(frame));
    else (target as SSENodeTarget).write(frame);
  }

  const body = new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c;
      },
      // A reader is waiting: hand it everything sent so far, then each frame as it is sent.
      pull() {
        if (mode !== PENDING) return;
        mode = WEB;
        for (const frame of pending) controller.enqueue(encoder.encode(frame));
        pending = [];
        if (!isOpen) controller.close();
      },
      cancel() {
        cancelled = true;
        close();
      },
    },
    { highWaterMark: 0 },
  );

  claims.set(body, (claimant) => {
    if (mode !== PENDING || cancelled) return undefined;
    mode = NODE;
    target = claimant;
    // One write, so the frames sent so far go out as one chunk on every Node
    // version (Node 20 and 22 frame each corked write as its own chunk).
    if (pending.length > 0) claimant.write(pending.join(""));
    pending = [];
    if (!isOpen) claimant.end();
    return close;
  });

  // Keep-alive ping
  if (pingInterval > 0) {
    pingTimer = setInterval(() => {
      if (isOpen) emit(": ping\n\n");
    }, pingInterval);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;

    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }

    request.signal?.removeEventListener("abort", close);
    if (mode === WEB && !cancelled) controller.close();
    else if (mode === NODE) (target as SSENodeTarget).end();
    onClose?.();
  }

  // Detect client disconnect via abort signal
  if (request.signal?.aborted) close();
  else request.signal?.addEventListener("abort", close, { once: true });

  const headers: Record<string, string> = {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    ...options?.headers,
  };

  const response = new Response(body, {
    status: 200,
    headers,
  });

  let lastActivity = Date.now();

  const channel: SSEChannel = {
    send(event: SSEEvent) {
      if (!isOpen) return;
      lastActivity = Date.now();
      emit(formatSSEEvent(event));
    },
    sendData(data: unknown) {
      this.send({ data });
    },
    close,
    get response() {
      return response;
    },
    get open() {
      return isOpen;
    },
    get lastActivity() {
      return lastActivity;
    },
  };

  return channel;
}

/**
 * SSE broadcast hub, fan-out events to multiple connected clients.
 *
 * Usage:
 * ```ts
 * const hub = createSSEHub();
 *
 * app.get('/events', (req, reply) => {
 *   const channel = hub.subscribe(req);
 *   return channel.response;
 * });
 *
 * // Broadcast to all connected clients
 * hub.broadcast({ event: 'update', data: { count: 42 } });
 * ```
 */
/** Options for configuring the SSE broadcast hub. */
export interface SSEHubOptions {
  /** Maximum idle time in ms before a channel is auto-closed (default: 300_000 = 5 minutes) */
  maxIdleMs?: number;
  /** Interval in ms between cleanup sweeps (default: 60_000 = 1 minute) */
  cleanupIntervalMs?: number;
}

export interface SSEHub {
  /** Subscribe a new client, returns the SSEChannel for that client */
  subscribe(request: Request, options?: SSEStreamOptions): SSEChannel;
  /** Broadcast an event to all connected clients */
  broadcast(event: SSEEvent): void;
  /** Broadcast raw data to all clients */
  broadcastData(data: unknown): void;
  /** Number of connected clients */
  readonly size: number;
  /** Close all connections and stop cleanup timer */
  closeAll(): void;
}

export function createSSEHub(hubOptions?: SSEHubOptions): SSEHub {
  const channels = new Set<SSEChannel>();
  const maxIdleMs = hubOptions?.maxIdleMs ?? 300_000;
  const cleanupIntervalMs = hubOptions?.cleanupIntervalMs ?? 60_000;

  // Periodic cleanup of idle channels
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const channel of channels) {
      if (channel.open && now - channel.lastActivity > maxIdleMs) {
        channel.close();
        channels.delete(channel);
      }
    }
  }, cleanupIntervalMs);

  // Prevent timer from keeping the process alive
  if (typeof cleanupTimer === "object" && "unref" in cleanupTimer) {
    (cleanupTimer as { unref: () => void }).unref();
  }

  return {
    subscribe(request: Request, options?: SSEStreamOptions): SSEChannel {
      // A pre-aborted request closes synchronously during stream creation.
      let channel: SSEChannel | undefined;
      channel = createSSEStream(request, {
        ...options,
        onClose: () => {
          if (channel) channels.delete(channel);
          options?.onClose?.();
        },
      });
      if (channel.open) channels.add(channel);
      return channel;
    },

    broadcast(event: SSEEvent) {
      for (const channel of channels) {
        channel.send(event);
      }
    },

    broadcastData(data: unknown) {
      this.broadcast({ data });
    },

    get size() {
      return channels.size;
    },

    closeAll() {
      clearInterval(cleanupTimer);
      for (const channel of channels) {
        channel.close();
      }
      channels.clear();
    },
  };
}
