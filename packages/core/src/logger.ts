// @celsian/core -- Structured JSON logger (pino-style)

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

export interface Logger {
  trace(msg: string, data?: Record<string, unknown>): void;
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
  fatal(msg: string, data?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
  /** Set the threshold on the root logger. Children inherit it and ignore direct assignments. */
  level: LogLevel;
}

const LEVEL_VALUES: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export interface LoggerOptions {
  level?: LogLevel;
  /** Override output for testing -- default: process.stdout.write */
  destination?: (line: string) => void;
  /** Static bindings merged into every log line */
  bindings?: Record<string, unknown>;
}

// Match complete credential field names so diagnostic fields such as tokenCount survive.
const credentialField =
  /^(?:(?:proxy-)?authorization|cookie|set-cookie|(?:x[-_])?api[-_]?key|password|passwd|secret|client[-_]?secret|jwt[-_]?secret|token|(?:access|refresh|id)[-_]?token|private[-_]?key)$/i;

function redactField(key: string, value: unknown): unknown {
  return credentialField.test(key) ? "[REDACTED]" : value;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  let level = options.level ?? "info";
  let minLevel = LEVEL_VALUES[level];
  const write = options.destination ?? ((line: string) => console.log(line));

  function withBindings(bindings: Record<string, unknown>, root: boolean): Logger {
    function log(severity: LogLevel, msg: string, data?: Record<string, unknown>): void {
      if (LEVEL_VALUES[severity] < minLevel) return;
      write(JSON.stringify({ level: severity, time: Date.now(), ...bindings, msg, ...data }, redactField));
    }

    return {
      get level() {
        return level;
      },
      set level(next: LogLevel) {
        if (root) {
          level = next;
          minLevel = LEVEL_VALUES[next];
        }
      },
      trace: (msg, data) => log("trace", msg, data),
      debug: (msg, data) => log("debug", msg, data),
      info: (msg, data) => log("info", msg, data),
      warn: (msg, data) => log("warn", msg, data),
      error: (msg, data) => log("error", msg, data),
      fatal: (msg, data) => log("fatal", msg, data),
      child: (extra) => withBindings({ ...bindings, ...extra }, false),
    };
  }

  return withBindings(options.bindings ?? {}, true);
}

let _idCounter = 0;

export function generateRequestId(): string {
  _idCounter = (_idCounter + 1) % 0x7fffffff;
  return `${Date.now().toString(36)}-${_idCounter.toString(36)}`;
}
