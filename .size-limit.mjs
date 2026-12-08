// Bundle-size budgets for the published runtime entries (INF-04).
// Uses a .mjs config (not .json) because the dist code targets Node/edge:
// we must set esbuild platform=node + format=esm (the packages use node:
// builtins and top-level await, which the default browser/iife mode rejects).
// Adapters ignore @celsian/core so each budget tracks the adapter alone.
//
// Budgets are ~20% above sizes measured on 2026-07-26, re-baselined for the
// 0.6.0 hardening release (minified + brotli): core 58.1 kB; adapters:
// bun 948 B, cloudflare 511 B, deno 445 B, fly 1.24 kB, lambda 1.08 kB,
// node 902 B, railway 991 B, vercel 1.02 kB.
//
// Why the jump from the 2026-06-10 / 0.5.2 baseline (core 34.26 kB, bun 378 B,
// vercel 666 B): 0.6.0 added real security code to the runtime, not bloat.
// In core: file-serving root confinement with O_NOFOLLOW, redirect target
// validation, router path-alias rejection and strictParams, upload magic-byte
// sniffing plus filename sanitization, SHA-256 ETags, SSE field sanitization,
// session-bound CSRF with Sec-Fetch-Site checks, request-derived cookie Secure
// policy, the WebSocket upgrade gate (origin allow-list, hook execution,
// per-IP connection cap), the dead-letter queue with lease tokens and
// heartbeats, serverless cron detection, and lazy context-chain hook
// resolution. adapter-bun grew because its WebSocket handler
// (open/message/close/drain plus the shared upgrade gate) went from a missing
// key to a real implementation; adapter-vercel grew because
// createVercelCronHandler now actually runs cron jobs. adapter-node SHRANK
// (2.01 kB -> 902 B) because the unimplemented build adapter was removed, so
// its budget is tightened rather than left as dead headroom.
//
// Re-baselined 2026-12-08 for security and deploy-output hardening:
// adapter-fly (1.24 kB -> 1.50 kB) and adapter-railway (991 B -> 1.28 kB)
// now honor buildEnd({ serverEntry }), validate interpolated TOML/Dockerfile/
// Procfile fields against injection, and run Railway Docker images as non-root
// USER celsian; adapter-lambda (1.08 kB -> 1.40 kB) validates malformed
// hosts/URLs with 400 Bad Request and preserves empty-string headers;
// adapter-vercel (1.02 kB -> 1.23 kB) gates forwarded host/proto behind
// trustProxy/trustedHosts with 400 authority validation and guards process.env.
// adapter-node shrank (902 B -> 667 B) after delegating static/serve paths to
// core, so its limit is tightened to 850 B.
//
// Re-baseline procedure: run `pnpm size`, then set each limit ~15-20% above
// the reported figure and record the date and the reason here. Do not raise a
// budget without an entry above saying what was added.
const node = (config) => ({ ...config, platform: "node", format: "esm" });

const adapters = [
  ["adapter-bun", "1.15 KB"],
  ["adapter-cloudflare", "620 B"],
  ["adapter-deno", "540 B"],
  ["adapter-fly", "1.8 KB"],
  ["adapter-lambda", "1.65 KB"],
  ["adapter-node", "850 B"],
  ["adapter-railway", "1.55 KB"],
  ["adapter-vercel", "1.5 KB"],
];

export default [
  {
    name: "@celsian/core",
    path: "packages/core/dist/index.js",
    limit: "70 KB",
    modifyEsbuildConfig: node,
  },
  ...adapters.map(([pkg, limit]) => ({
    name: `@celsian/${pkg}`,
    path: `packages/${pkg}/dist/index.js`,
    limit,
    ignore: ["@celsian/core"],
    modifyEsbuildConfig: node,
  })),
];
