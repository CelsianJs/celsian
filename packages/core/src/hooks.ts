// @celsian/core, Hook store + execution

import { reportHookError } from "./error-handler.js";
import type { Logger } from "./logger.js";
import { replySentResponse } from "./reply.js";
import type { CelsianReply, CelsianRequest, HookHandler, OnErrorHandler } from "./types.js";

/** Storage for all lifecycle hook arrays in the 8-hook pipeline. */
export interface HookStore {
  onRequest: HookHandler[];
  preParsing: HookHandler[];
  preValidation: HookHandler[];
  preHandler: HookHandler[];
  preSerialization: HookHandler[];
  onSend: HookHandler[];
  onResponse: HookHandler[];
  onError: OnErrorHandler[];
}

/** Create an empty hook store with all lifecycle slots initialized. */
export function createHookStore(): HookStore {
  return {
    onRequest: [],
    preParsing: [],
    preValidation: [],
    preHandler: [],
    preSerialization: [],
    onSend: [],
    onResponse: [],
    onError: [],
  };
}

/** Shallow-clone a hook store for child plugin encapsulation contexts. */
export function cloneHookStore(source: HookStore): HookStore {
  return {
    onRequest: [...source.onRequest],
    preParsing: [...source.preParsing],
    preValidation: [...source.preValidation],
    preHandler: [...source.preHandler],
    preSerialization: [...source.preSerialization],
    onSend: [...source.onSend],
    onResponse: [...source.onResponse],
    onError: [...source.onError],
  };
}

/**
 * Run hooks in order; stop at the first that returns a Response or sends the
 * reply, and resolve with that Response (null when none did). The promise form
 * of {@link runHooksSyncFirst}, which holds the one implementation.
 */
export async function runHooks(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
): Promise<Response | null> {
  return runHooksSyncFirst(hooks, request, reply);
}

/**
 * Run every hook in order, without stopping when the reply is sent: onSend
 * hooks run on a sent reply (CORS, timing, logging all need to). The promise
 * form of {@link runOnSendHooksSyncFirst}, which holds the one implementation.
 */
export async function runOnSendHooks(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
): Promise<void> {
  await runOnSendHooksSyncFirst(hooks, request, reply);
}

/** What a hook's settled result means for the chain: a Response to send, or null to go on. */
function hookOutcome(result: unknown, reply: CelsianReply): Response | null {
  if (result instanceof Response) return result;
  // A hook that called e.g. `reply.unauthorized()` without returning it
  // still answered: send what it built, not an empty body.
  if (reply.sent) return replySentResponse(reply) ?? reply.send(null);
  return null;
}

/** True for a value with a `catch` method, as a promise has. */
function isCatchable(value: unknown): value is Promise<unknown> {
  return value !== null && typeof value === "object" && typeof (value as { catch?: unknown }).catch === "function";
}

/** True for anything `await` would treat as a promise. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && typeof value === "object" && typeof (value as { then?: unknown }).then === "function";
}

/**
 * Run hooks in order and stop at the first that returns a Response or sends
 * the reply. A chain of synchronous hooks finishes synchronously: a promise is
 * made only from the first hook that returns a thenable, and every hook after
 * it is awaited. A synchronous throw propagates to the caller.
 */
export function runHooksSyncFirst(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
): Response | null | Promise<Response | null> {
  for (let i = 0; i < hooks.length; i++) {
    const result: unknown = hooks[i](request, reply);
    if (isThenable(result)) return finishHooksAsync(hooks, i, result, request, reply);
    const outcome = hookOutcome(result, reply);
    if (outcome !== null) return outcome;
  }
  return null;
}

async function finishHooksAsync(
  hooks: HookHandler[],
  index: number,
  pending: PromiseLike<unknown>,
  request: CelsianRequest,
  reply: CelsianReply,
): Promise<Response | null> {
  let outcome = hookOutcome(await pending, reply);
  for (let i = index + 1; outcome === null && i < hooks.length; i++) {
    outcome = hookOutcome(await hooks[i](request, reply), reply);
  }
  return outcome;
}

/** Run every onSend hook in order; synchronous until a hook returns a thenable. */
export function runOnSendHooksSyncFirst(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
): void | Promise<void> {
  for (let i = 0; i < hooks.length; i++) {
    const result: unknown = hooks[i](request, reply);
    if (isThenable(result)) return finishOnSendHooksAsync(hooks, i, result, request, reply);
  }
}

async function finishOnSendHooksAsync(
  hooks: HookHandler[],
  index: number,
  pending: PromiseLike<unknown>,
  request: CelsianRequest,
  reply: CelsianReply,
): Promise<void> {
  await pending;
  for (let i = index + 1; i < hooks.length; i++) {
    await hooks[i](request, reply);
  }
}

/** Run hooks without awaiting -- errors are logged, not thrown. Used for onResponse. */
export function runHooksFireAndForget(
  hooks: HookHandler[],
  request: CelsianRequest,
  reply: CelsianReply,
  logger?: Pick<Logger, "error"> | null,
): void {
  for (const hook of hooks) {
    try {
      const result: unknown = hook(request, reply);
      // A rejected promise is reported, not left unhandled.
      if (isCatchable(result)) {
        result.catch((err: unknown) => reportHookError(logger, "fire-and-forget hook error", err, request));
      }
    } catch (err) {
      // A synchronous throw must not abort the remaining hooks, but it is still
      // a bug, report it through the same path as an async rejection instead of
      // letting it vanish.
      reportHookError(logger, "fire-and-forget hook error", err, request);
    }
  }
}
