// @celsian/core -- the one rule for "is this production"
//
// Every check in Celsian that depends on the environment goes through these
// two functions, so `NODE_ENV` and `CELSIAN_ENV` mean the same thing
// everywhere. `process` is read only where it exists (edge runtimes have none).

function envValue(name: "NODE_ENV" | "CELSIAN_ENV"): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

/**
 * True when `NODE_ENV` or `CELSIAN_ENV` is `"production"`. Decides what is
 * strict in production: the default bind address, refusing weak JWT secrets,
 * requiring a CSRF secret.
 */
export function isProduction(): boolean {
  return envValue("NODE_ENV") === "production" || envValue("CELSIAN_ENV") === "production";
}

/**
 * True only when `NODE_ENV` or `CELSIAN_ENV` is `"development"` or `"test"`,
 * and neither is `"production"`. Error responses carry the error's own
 * message and stack only then. With the environment unset they are
 * sanitized, so a deploy that forgets `NODE_ENV` does not leak internals.
 */
export function exposesErrorDetails(): boolean {
  if (isProduction()) return false;
  const nodeEnv = envValue("NODE_ENV");
  const celsianEnv = envValue("CELSIAN_ENV");
  return nodeEnv === "development" || nodeEnv === "test" || celsianEnv === "development" || celsianEnv === "test";
}
