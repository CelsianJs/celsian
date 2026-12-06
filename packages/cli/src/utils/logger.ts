// @celsian/cli: Logger with colored output
//
// Colors follow the usual conventions so CI logs and agents reading the
// output get plain text: NO_COLOR (any non-empty value) turns them off,
// FORCE_COLOR turns them on ("0" or "false" turns them off), and otherwise
// they are used only when the stream is a terminal.

interface ColorEnv {
  NO_COLOR?: string;
  FORCE_COLOR?: string;
}

/** Whether to emit ANSI colors on a stream, given the environment. */
export function shouldUseColor(env: ColorEnv, isTTY: boolean | undefined): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined) return env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false";
  return isTTY === true;
}

const stdoutColor = shouldUseColor(process.env, process.stdout?.isTTY);
const stderrColor = shouldUseColor(process.env, process.stderr?.isTTY);

function paint(enabled: boolean, code: string, text: string): string {
  return enabled ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export const logger = {
  info(msg: string) {
    console.log(`${paint(stdoutColor, "36", "ℹ")} ${msg}`);
  },
  success(msg: string) {
    console.log(`${paint(stdoutColor, "32", "✓")} ${msg}`);
  },
  warn(msg: string) {
    console.log(`${paint(stdoutColor, "33", "⚠")} ${msg}`);
  },
  error(msg: string) {
    console.error(`${paint(stderrColor, "31", "✗")} ${msg}`);
  },
  dim(msg: string) {
    console.log(paint(stdoutColor, "2", msg));
  },
  /** A dimmed follow-up line to an error, on stderr next to it. */
  hint(msg: string) {
    console.error(paint(stderrColor, "2", msg));
  },
  bold(msg: string) {
    console.log(paint(stdoutColor, "1", msg));
  },
  blue(msg: string) {
    console.log(paint(stdoutColor, "34", msg));
  },
};
