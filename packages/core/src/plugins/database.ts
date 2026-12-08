// @celsian/core -- Database connection pool plugin

import { CelsianError } from "../errors.js";
import type { HookHandler, PluginFunction } from "../types.js";

export interface DatabasePool {
  /** Execute a query */
  query(sql: string, params?: unknown[]): Promise<unknown>;
  /** Check if the pool is healthy (for readiness probes) */
  isHealthy?(): Promise<boolean>;
  /** Close all connections */
  close(): Promise<void>;
}

/** Extended pool interface for transaction support */
export interface TransactionCapablePool extends DatabasePool {
  /** Begin a transaction and return a transaction client */
  beginTransaction(): Promise<TransactionClient>;
}

export interface TransactionClient {
  /** Execute a query within the transaction */
  query(sql: string, params?: unknown[]): Promise<unknown>;
  /** Commit the transaction */
  commit(): Promise<void>;
  /** Rollback the transaction */
  rollback(): Promise<void>;
}

export interface DatabaseOptions<T extends DatabasePool = DatabasePool> {
  /** Factory function to create the pool (called once on plugin registration) */
  createPool: () => T | Promise<T>;
  /** Decoration name on app and request (default: 'db') */
  name?: string;
}

export function database<T extends DatabasePool>(options: DatabaseOptions<T>): PluginFunction {
  return async function databasePlugin(app) {
    const name = options.name ?? "db";
    const pool = await options.createPool();

    // Decorate app with the pool
    app.decorate(name, pool);

    // Decorate request so handlers can access req.db
    app.decorateRequest(name, pool);
  };
}

/**
 * Create a preHandler hook that wraps the request in a database transaction.
 * Auto-commits on success, auto-rollbacks on error.
 * The transaction client is available as `req.tx`.
 */
export function withTransaction(options?: { poolName?: string }): HookHandler {
  const poolName = options?.poolName ?? "db";

  return async (request, _reply) => {
    const pool = (request as Record<string, unknown>)[poolName] as TransactionCapablePool | undefined;
    if (!pool || typeof pool.beginTransaction !== "function") {
      throw new CelsianError(
        `withTransaction: no transaction-capable pool found at request.${poolName}. ` +
          `Register the database plugin first and ensure your pool implements beginTransaction().`,
      );
    }

    const tx = await pool.beginTransaction();
    (request as Record<string, unknown>).tx = tx;

    // Store a cleanup flag -- the onResponse hook will commit/rollback
    (request as Record<string, unknown>)._txPending = true;
  };
}

/**
 * Plugin that auto-commits/rollbacks transactions set up by withTransaction().
 * Register this once globally: app.register(transactionLifecycle(), { encapsulate: false })
 */
export function transactionLifecycle(): PluginFunction {
  return function transactionLifecyclePlugin(app) {
    // Commit on 1xx-3xx responses, rollback on 4xx-5xx responses.
    // If commit throws, roll back and rethrow so the client gets 500 instead of 200.
    app.addHook("onSend", async (request, reply) => {
      const state = request as Record<string, unknown>;
      const tx = state.tx as TransactionClient | undefined;
      if (!tx || !state._txPending) return;

      state._txPending = false;
      if (reply.statusCode >= 400) {
        await tx.rollback();
        return;
      }

      try {
        await tx.commit();
      } catch (commitError) {
        try {
          await tx.rollback();
        } catch {
          // Preserve the original commit error so the caller sees why commit failed.
        }
        throw commitError;
      }
    });

    // On error, rollback immediately.
    app.addHook("onError", async (_error, request) => {
      const state = request as Record<string, unknown>;
      const tx = state.tx as TransactionClient | undefined;
      if (tx && state._txPending) {
        state._txPending = false;
        await tx.rollback();
      }
    });

    // Safety net: ensure any transaction still pending when the response finishes
    // (for example after an aborted or timed-out lifecycle) is rolled back.
    app.addHook("onResponse", async (request) => {
      const state = request as Record<string, unknown>;
      const tx = state.tx as TransactionClient | undefined;
      if (tx && state._txPending) {
        state._txPending = false;
        await tx.rollback();
      }
    });
  };
}
