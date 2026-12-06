// @celsian/core -- a hook that fails after the response is decided is never silent
//
// onSend, onResponse, onError and the custom error handler can fail at a
// point where the failure cannot reach the client. Each one is logged through
// the app's logger with the request id, or on stderr with the request line
// when the app has no logger (the default `createApp()`), where it used to go
// to the silent no-op logger and vanish.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { Logger } from "../src/logger.js";

function recordingLogger() {
  const errors: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
  const logger: Logger = {
    level: "info",
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (msg: string, meta?: Record<string, unknown>) => {
      errors.push({ msg, meta });
    },
    fatal: () => {},
    child: () => logger,
  };
  return { logger, errors };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a failing hook is logged with the request id", () => {
  it("onSend: through the app's logger", async () => {
    const { logger, errors } = recordingLogger();
    const app = createApp({ logger });
    app.addHook("onSend", () => {
      throw new Error("onSend failed");
    });
    app.get("/x", () => ({ ok: 1 }));

    await app.inject({ url: "/x" });
    const entry = errors.find((e) => e.meta?.error === "onSend failed");
    expect(entry?.meta?.requestId).toEqual(expect.any(String));
  });

  it("onSend: on stderr when the app has no logger", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp();
    app.addHook("onSend", () => {
      throw new Error("onSend failed");
    });
    app.get("/x", () => ({ ok: 1 }));

    await app.inject({ url: "/x?token=secret" });
    const printed = stderr.mock.calls.find((call) => String(call[0]).includes("onSend"));
    expect(printed?.[0]).toBe("[celsian] onSend hook error (GET /x):");
    expect(printed?.[1]).toEqual(expect.objectContaining({ message: "onSend failed" }));
  });

  it("onResponse: on stderr when the app has no logger", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp();
    app.addHook("onResponse", async () => {
      throw new Error("onResponse failed");
    });
    app.get("/x", () => ({ ok: 1 }));

    await app.inject({ url: "/x" });
    await settle();
    expect(stderr).toHaveBeenCalledWith(
      "[celsian] fire-and-forget hook error (GET /x):",
      expect.objectContaining({ message: "onResponse failed" }),
    );
  });

  it("onResponse: through the app's logger with the request id", async () => {
    const { logger, errors } = recordingLogger();
    const app = createApp({ logger });
    app.addHook("onResponse", () => {
      throw new Error("onResponse failed");
    });
    app.get("/x", () => ({ ok: 1 }));

    await app.inject({ url: "/x" });
    await settle();
    const entry = errors.find((e) => e.meta?.error === "onResponse failed");
    expect(entry?.meta?.requestId).toEqual(expect.any(String));
  });

  it("onError hook and the custom error handler: with the request id", async () => {
    const { logger, errors } = recordingLogger();
    const app = createApp({ logger });
    app.setErrorHandler(() => {
      throw new Error("handler failed");
    });
    app.addHook("onError", () => {
      throw new Error("hook failed");
    });
    app.get("/x", () => {
      throw new Error("route failed");
    });

    const res = await app.inject({ url: "/x" });
    expect(res.status).toBe(500);
    const handler = errors.find((e) => e.msg === "custom error handler failed");
    const hook = errors.find((e) => e.msg === "onError hook failed");
    expect(handler?.meta).toEqual({ requestId: expect.any(String), error: "handler failed" });
    expect(hook?.meta).toEqual({ requestId: expect.any(String), error: "hook failed" });
  });
});
