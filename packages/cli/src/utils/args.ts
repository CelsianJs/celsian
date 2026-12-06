// @celsian/cli -- Declarative argv parsing shared by every command
//
// Each command declares its flags and positionals once. The same spec drives
// parsing (so an unknown or misspelled flag is an error instead of being
// silently ignored) and the per-command `--help` text (so help cannot drift
// from what the parser accepts).

/** A user-facing usage problem: printed with a pointer to `--help`, exit 1. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface FlagSpec {
  /** Long name without dashes, e.g. "entry" for `--entry`. */
  name: string;
  /** Single-letter alias without the dash, e.g. "e" for `-e`. */
  short?: string;
  /** Placeholder for the value in help output. Absent for boolean flags. */
  value?: string;
  description: string;
}

export interface PositionalSpec {
  name: string;
  required?: boolean;
  description: string;
}

export interface CommandSpec {
  name: string;
  aliases?: string[];
  /** One line for the top-level command list. */
  summary: string;
  positionals?: PositionalSpec[];
  flags?: FlagSpec[];
  /** Extra lines appended to the command's help (examples, notes). */
  notes?: string[];
}

export interface ParsedCommandArgs {
  positionals: string[];
  /** Value flags map to their string value, boolean flags to `true`. */
  flags: Map<string, string | true>;
  help: boolean;
}

/** The `--help` flag every command accepts. `-h` is reserved for `dev --host`. */
export const HELP_FLAG: FlagSpec = { name: "help", description: "Show help for this command" };

/** The `--json` flag shared by the machine-readable commands. */
export const JSON_FLAG: FlagSpec = {
  name: "json",
  description: "Print one JSON document on stdout (errors too), nothing else",
};

/**
 * Parse the arguments that follow the command name.
 *
 * Accepts `--flag value`, `--flag=value`, `-f value`, `-f=value`, and `--` to
 * end option parsing. `--help` short-circuits: anything after it is ignored.
 */
export function parseCommandArgs(spec: CommandSpec, argv: readonly string[]): ParsedCommandArgs {
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  const specs = spec.flags ?? [];
  const byLong = new Map(specs.map((f) => [f.name, f]));
  const byShort = new Map(specs.filter((f) => f.short).map((f) => [f.short as string, f]));

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;

    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--help" || (arg === "-h" && !byShort.has("h"))) {
      return { positionals, flags, help: true };
    }
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }

    const eq = arg.indexOf("=");
    const rawName = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const flag = rawName.startsWith("--") ? byLong.get(rawName.slice(2)) : byShort.get(rawName.slice(1));

    if (!flag) {
      throw new UsageError(`Unknown option "${rawName}" for \`celsian ${spec.name}\`.`);
    }

    if (flag.value === undefined) {
      if (inline !== undefined) {
        throw new UsageError(`Option --${flag.name} does not take a value (got "${arg}").`);
      }
      flags.set(flag.name, true);
      continue;
    }

    let value = inline;
    if (value === undefined) {
      const next = argv[i + 1];
      // A following flag means the value is missing, not that the value is "--json".
      if (next === undefined || (next.startsWith("-") && next !== "-")) {
        throw new UsageError(`Option --${flag.name} needs a value: --${flag.name} <${flag.value}>.`);
      }
      value = next;
      i++;
    }
    if (value === "") {
      throw new UsageError(`Option --${flag.name} needs a value: --${flag.name} <${flag.value}>.`);
    }
    flags.set(flag.name, value);
  }

  const declared = spec.positionals ?? [];
  const missing = declared.find((p, index) => p.required && positionals[index] === undefined);
  if (missing) {
    throw new UsageError(`Missing required argument <${missing.name}>.`);
  }
  if (positionals.length > declared.length) {
    throw new UsageError(`Unexpected argument "${positionals[declared.length]}".`);
  }

  return { positionals, flags, help: false };
}

/** Read a value flag. Boolean flags are never passed here. */
export function stringFlag(parsed: ParsedCommandArgs, name: string): string | undefined {
  const value = parsed.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

export function booleanFlag(parsed: ParsedCommandArgs, name: string): boolean {
  return parsed.flags.get(name) === true;
}

/** The usage line for a command, e.g. `celsian routes [entry] [options]`. */
export function usageLine(spec: CommandSpec): string {
  const parts = [`celsian ${spec.name}`];
  for (const p of spec.positionals ?? []) parts.push(p.required ? `<${p.name}>` : `[${p.name}]`);
  if ((spec.flags ?? []).length > 0) parts.push("[options]");
  return parts.join(" ");
}

function flagLabel(flag: FlagSpec): string {
  const names = flag.short ? `--${flag.name}, -${flag.short}` : `--${flag.name}`;
  return flag.value ? `${names} <${flag.value}>` : names;
}

/** Full help text for one command. */
export function commandHelp(spec: CommandSpec): string {
  const lines = ["", `  Usage: ${usageLine(spec)}`, "", `  ${spec.summary}`];
  if (spec.aliases && spec.aliases.length > 0) {
    lines.push("", `  Alias: ${spec.aliases.map((a) => `celsian ${a}`).join(", ")}`);
  }

  const positionals = spec.positionals ?? [];
  if (positionals.length > 0) {
    lines.push("", "  Arguments:");
    const width = Math.max(...positionals.map((p) => p.name.length)) + 2;
    for (const p of positionals) lines.push(`    ${p.name.padEnd(width)}  ${p.description}`);
  }

  const flags = [...(spec.flags ?? []), HELP_FLAG];
  lines.push("", "  Options:");
  const width = Math.max(...flags.map((f) => flagLabel(f).length));
  for (const f of flags) lines.push(`    ${flagLabel(f).padEnd(width)}  ${f.description}`);

  if (spec.notes && spec.notes.length > 0) {
    lines.push("");
    for (const note of spec.notes) lines.push(note === "" ? "" : `  ${note}`);
  }
  lines.push("");
  return lines.join("\n");
}
