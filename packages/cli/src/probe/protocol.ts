// @celsian/cli -- Wire format between the CLI and its probe loader

/** Prefix of the stdout line that carries the probe's JSON answer. */
export const RESULT_MARKER = "__CELSIAN_APP__:";

/** Printed on stderr when the entry exports no CelsianApp. */
export const NO_APP_MARKER = "__CELSIAN_NO_APP__";

/** What the CLI asks the loader for. Sent as JSON in CELSIAN_PROBE_REQUEST. */
export type ProbeRequest =
  | { mode: "routes" }
  | {
      mode: "openapi";
      /** Absolute URL of a module exporting `generateOpenAPISpec` (the CLI's own core). */
      generatorUrl: string;
    }
  | {
      mode: "validate";
      /** Absolute URL of a module exporting `fromSchema`, used when the project's own cannot be resolved. */
      schemaUrl: string;
      /** Absolute URL of a module exporting core's `Router`, used when the project's own cannot be resolved. */
      coreUrl: string;
      method: string;
      /** Request path, optionally with a query string. */
      path: string;
      body?: unknown;
      hasBody: boolean;
      /** Extra query string, merged after the one in `path`. */
      query: string;
    };

/** A route as the probe reports it: JSON-safe, never raw schema or handler objects. */
export interface RouteSummary {
  method: string;
  url: string;
  kind: string;
  /** Which parts of the request/response the route validates. */
  schemas: Array<"params" | "querystring" | "body" | "response">;
  description?: string;
}

export interface SchemaCheck {
  valid: boolean;
  issues: Array<{ message: string; path: string }>;
}

export type ValidateResult =
  | { matched: false; valid: false; error: string }
  | {
      matched: true;
      route: RouteSummary;
      params: Record<string, string>;
      valid: boolean;
      checked: Partial<Record<"params" | "querystring" | "body", SchemaCheck>>;
    };

export interface OpenAPIResult {
  /** "served": fetched from the app's openapi() route. "generated": built from the route table. */
  source: "served" | "generated";
  url?: string;
  /** Why the served document could not be used, when there was one. */
  note?: string;
  document: unknown;
}
