// @celsian/core -- one timer per app for every request running under a timeout

import { HttpError } from "./errors.js";

/**
 * What {@link TimeoutQueue} needs from a request it times: a deadline, the
 * list links, and how to abort and reject it. The request's own object carries
 * these (DeferredSignal does), so queueing allocates nothing.
 */
export interface TimeoutEntry<E> {
  /** `performance.now()` value at which the request times out. */
  deadline: number;
  prev: E | null;
  next: E | null;
  /** True while the entry is in a queue. */
  queued: boolean;
  /** Rejects the request's response promise; set by {@link TimeoutQueue.run}. */
  reject: ((error: unknown) => void) | null;
  /** Called with the 504 error when the deadline passes. */
  abort(reason: unknown): void;
}

const MAX_TIMER_DELAY = 2_147_483_647;

/**
 * The requests of one app that are running under a timeout, in deadline
 * order, behind a single timer armed for the earliest deadline, so a request
 * costs no `setTimeout`, closure or Timeout object of its own.
 */
export class TimeoutQueue<E extends TimeoutEntry<E>> {
  private head: E | null = null;
  private tail: E | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = 0;

  /** The deadline for a request starting now with a timeout of `ms`. */
  static deadline(ms: number): number {
    return performance.now() + ms;
  }

  /**
   * Settle with `work`, or reject with a 504 (and abort `entry`) once
   * `entry.deadline` passes, exactly as racing `work` against a `setTimeout`
   * started before it did.
   */
  run(entry: E, work: Promise<Response>): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      entry.reject = reject;
      this.add(entry);
      work.then(
        (response) => {
          if (this.remove(entry)) resolve(response);
        },
        (error: unknown) => {
          if (this.remove(entry)) reject(error);
        },
      );
    });
  }

  private add(entry: E): void {
    entry.queued = true;
    // Deadlines arrive in order when every request has the same timeout.
    let after = this.tail;
    while (after !== null && after.deadline > entry.deadline) after = after.prev;
    entry.prev = after;
    entry.next = after === null ? this.head : after.next;
    if (entry.next === null) this.tail = entry;
    else entry.next.prev = entry;
    if (after === null) this.head = entry;
    else after.next = entry;
    if (this.head === entry) this.arm();
  }

  /** Unlink `entry`. False when it already timed out. */
  private remove(entry: E): boolean {
    if (!entry.queued) return false;
    entry.queued = false;
    if (entry.prev === null) this.head = entry.next;
    else entry.prev.next = entry.next;
    if (entry.next === null) this.tail = entry.prev;
    else entry.next.prev = entry.prev;
    entry.prev = null;
    entry.next = null;
    entry.reject = null;
    // An idle app must not keep the process alive with a pending timer.
    if (this.head === null && this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return true;
  }

  /** Make sure the timer fires by the head's deadline. */
  private arm(): void {
    const head = this.head;
    if (head === null) return;
    if (this.timer !== null) {
      if (this.timerAt <= head.deadline) return;
      clearTimeout(this.timer);
    }
    this.timerAt = head.deadline;
    // setTimeout turns a delay past 2^31 - 1 ms into 1 ms; cap it and re-arm.
    const delay = Math.min(MAX_TIMER_DELAY, Math.max(0, Math.ceil(head.deadline - performance.now())));
    this.timer = setTimeout(() => this.expire(), delay);
  }

  private expire(): void {
    this.timer = null;
    const now = performance.now();
    try {
      let entry = this.head;
      while (entry !== null && entry.deadline <= now) {
        const reject = entry.reject;
        this.remove(entry);
        entry.abort(new HttpError(504, "Gateway Timeout"));
        reject?.(new HttpError(504, "Gateway Timeout"));
        entry = this.head;
      }
    } finally {
      // Whatever happened to one request, the rest keep their timer.
      this.arm();
    }
  }
}
