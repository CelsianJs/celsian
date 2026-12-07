// @celsian/core -- Bounded UTF-8 queue checks for pending, Web and Node SSE

import { describe, expect, it, vi } from "vitest";
import { claimSSEBody, createSSEStream } from "../src/sse.js";

const data = "é€😀\ud800";
const frame = "data: é€😀\ufffd\n\n";
const bytes = new TextEncoder().encode(frame).byteLength;

describe("SSE buffer limits", () => {
  it.each(["pending", "Web"])("enforces the exact byte cap below the high-water mark in %s mode", async (mode) => {
    const onClose = vi.fn();
    const channel = createSSEStream(new Request("http://localhost/events"), {
      pingInterval: 0,
      highWaterMark: 64,
      maxBufferedBytes: bytes,
      onClose,
    });
    const reader = mode === "Web" ? channel.response.body?.getReader() : undefined;
    if (reader) {
      const ready = reader.read();
      channel.sendData("ready");
      await ready;
    }

    expect(channel.sendData(data)).toBe(true);
    expect(channel.bufferedAmount).toBe(bytes);
    expect(channel.sendData("x")).toBe(false);
    expect(channel.open).toBe(false);
    expect(channel.bufferedAmount).toBe(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    if (reader) await expect(reader.read()).rejects.toThrow("SSE client too slow");
    else expect(await channel.response.text()).toBe("");
  });

  it("keeps byte counts and backpressure consistent as a Web reader attaches", async () => {
    const channel = createSSEStream(new Request("http://localhost/events"), {
      pingInterval: 0,
      highWaterMark: bytes,
      maxBufferedBytes: 2 * bytes,
    });
    expect(channel.sendData(data)).toBe(false);
    expect(channel.sendData(data)).toBe(false);
    expect(channel.open).toBe(true);
    expect(channel.bufferedAmount).toBe(2 * bytes);

    const reader = channel.response.body?.getReader();
    if (!reader) throw new Error("Expected an SSE body");
    const drain = channel.drain();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(frame);
    expect(channel.bufferedAmount).toBe(bytes);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(frame);

    const next = reader.read();
    await drain;
    expect(channel.bufferedAmount).toBe(0);
    channel.close();
    expect((await next).done).toBe(true);
  });

  it("counts transport framing when Node takes the pending queue", () => {
    const channel = createSSEStream(new Request("http://localhost/events"), {
      pingInterval: 0,
      maxBufferedBytes: bytes,
    });
    expect(channel.sendData(data)).toBe(true);
    const body = channel.response.body;
    if (!body) throw new Error("Expected an SSE body");
    let queued = 0;
    const destroy = vi.fn();
    claimSSEBody(body, {
      write(chunk) {
        queued += new TextEncoder().encode(chunk).byteLength + 1;
      },
      end() {},
      destroy,
      buffered: () => queued,
      needsDrain: () => false,
      onDrain() {},
    });
    expect(destroy).toHaveBeenCalledOnce();
    expect(channel.open).toBe(false);
  });

  it("checks claimed Node transport bytes even when Node has not signaled drain", () => {
    const onClose = vi.fn();
    const channel = createSSEStream(new Request("http://localhost/events"), {
      pingInterval: 0,
      highWaterMark: 64,
      maxBufferedBytes: bytes,
      onClose,
    });
    expect(channel.sendData(data)).toBe(true);

    const body = channel.response.body;
    if (!body) throw new Error("Expected an SSE body");
    let queued = 0;
    const destroy = vi.fn(() => {
      queued = 0;
    });
    const close = claimSSEBody(body, {
      write(chunk) {
        queued += new TextEncoder().encode(chunk).byteLength;
      },
      end() {},
      destroy,
      buffered: () => queued,
      needsDrain: () => false,
      onDrain() {},
    });
    expect(close).toBeTypeOf("function");
    expect(channel.bufferedAmount).toBe(bytes);
    expect(channel.sendData("x")).toBe(false);
    expect(channel.bufferedAmount).toBe(0);
    expect(channel.open).toBe(false);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applies the pending cap to keepalive pings and releases the timer", async () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const channel = createSSEStream(new Request("http://localhost/events"), {
        highWaterMark: 64,
        maxBufferedBytes: 8,
        pingInterval: 10,
        onClose,
      });

      vi.advanceTimersByTime(10);
      expect(channel.bufferedAmount).toBe(8);
      expect(channel.open).toBe(true);
      vi.advanceTimersByTime(10);
      expect(channel.bufferedAmount).toBe(0);
      expect(channel.open).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(await channel.response.text()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
