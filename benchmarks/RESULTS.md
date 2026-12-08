# CelsianJS Benchmark Results

**Date:** 2026-12-08 (commit `30b7e05`, pre-0.8.0 release candidate)
**Node.js:** v22.23.5 (`NODE_ENV="production"`)
**Platform:** linux x64, AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 CPUs)
**Config:** 10 connections, 5s measured per pass, 2s discarded warmup, n=5 repetitions
**Frameworks:** `@celsian/core` 0.7.0 (workspace), `express` 5.3.0, `fastify` 5.12.8, `hono` 4.13.23 + `@hono/node-server` 2.1.11

> Reproduce locally: `NODE_ENV=production pnpm bench` (throughput) and
> `for fw in celsian express fastify hono; do NODE_OPTIONS=--expose-gc npx tsx benchmarks/mem.ts $fw; done` (memory).

---

## Summary of 2026-12-08 Run

All 100 measured passes passed the full response contract cleanly: every response matched the exact expected status and body, every warmup response and keep-alive probe met the header and framing contract, zero requests were dropped, and zero bytes were written to stdout/stderr by any fixture after ready.

- **CelsianJS vs Express 5.3.0:** CelsianJS won **25 of 25** paired within-repetition comparisons across all five scenarios (median ratios **2.84x to 3.26x** Express, with `0.0 ms` p99 latency vs Express `1.0-2.0 ms`). Even taking the lowest CelsianJS sample against the highest Express sample in every scenario, CelsianJS stayed more than 2.5x ahead.
- **Error-handling deficit closed:** In the July 2026 run, error handling was CelsianJS's sharpest bottleneck at `0.58x` Express. Fast-pathing the error response closed that gap: CelsianJS now measures **57,000 req/s** vs Express **19,300 req/s** (**2.95x Express**, 5/5 paired wins).
- **Isolated RSS cut by 60%:** In `benchmarks/mem.ts` (isolated processes, post-GC), CelsianJS RSS dropped from `328.1 MB` in July 2026 to **129.9 MB** (`19.0 MB` heap used), below Express (`195.8 MB`) and alongside Fastify (`123.2 MB`) and Hono (`118.6 MB`).
- **Position vs Fastify and Hono:** Fastify 5.12.8 remains the fastest Node-native server on four of five scenarios (Hono leads error handling). CelsianJS tracks within ~15-25% of Fastify across scenarios and matches Hono on the 5-middleware chain (`63,400` vs `63,100` req/s, CIs overlap).
- **Variance disclosure:** Host load average during this run was `15.29` at start and `16.63` at end across 32 CPUs, producing a worst relative standard deviation of **19.4%** (Hono's JSON response rep 2 spiked to `123,700` req/s; CelsianJS's own SDs ranged from `4.0%` on JSON body parsing to `14.9%` on JSON response). The harness flags this spread as above its `<5%` idle-box threshold, so treat narrow margins between Fastify, Hono, and CelsianJS as indicative rather than exact.

---

## Throughput by scenario (2026-12-08)

Median of 5 runs, rounded to the nearest 100 req/s. "SD" is the sample standard deviation as a percentage of the mean. "CI" is the 95% confidence interval half-width of the mean. **Read the SD column before reading anything else.**

### JSON response

| Framework | Median req/s |  +/- CI | SD (%) |         Min .. Max | p50 ms | p99 ms |
| --------- | -----------: | ------: | -----: | -----------------: | -----: | -----: |
| Fastify   |       87,700 |     800 |    0.8 |   86,600 .. 88,200 |    0.0 |    0.0 |
| Hono      |       84,200 |  22,100 |   19.4 |  82,700 .. 123,700 |    0.0 |    0.0 |
| CelsianJS |       67,100 |  13,300 |   14.9 |   61,700 .. 86,000 |    0.0 |    0.0 |
| Express   |       23,400 |   2,200 |    7.7 |   19,600 .. 23,900 |    0.0 |    1.0 |

### Route params

| Framework | Median req/s |  +/- CI | SD (%) |         Min .. Max | p50 ms | p99 ms |
| --------- | -----------: | ------: | -----: | -----------------: | -----: | -----: |
| Fastify   |       84,000 |     900 |    0.8 |   83,500 .. 85,400 |    0.0 |    0.0 |
| Hono      |       80,600 |   1,100 |    1.1 |   80,200 .. 82,300 |    0.0 |    0.0 |
| CelsianJS |       71,300 |   7,700 |    8.4 |   68,900 .. 84,400 |    0.0 |    0.0 |
| Express   |       22,800 |     300 |    1.1 |   22,400 .. 22,900 |    0.0 |    1.0 |

### Middleware chain (5)

| Framework | Median req/s |  +/- CI | SD (%) |         Min .. Max | p50 ms | p99 ms |
| --------- | -----------: | ------: | -----: | -----------------: | -----: | -----: |
| Fastify   |       77,900 |     700 |    0.7 |   77,600 .. 78,900 |    0.0 |    0.0 |
| CelsianJS |       63,400 |   9,800 |   11.9 |   58,600 .. 77,800 |    0.0 |    0.0 |
| Hono      |       63,100 |   6,100 |    7.6 |   59,500 .. 70,800 |    0.0 |    0.0 |
| Express   |       22,300 |   2,600 |    9.8 |   17,700 .. 22,800 |    0.0 |    1.0 |

### JSON body parsing

| Framework | Median req/s |  +/- CI | SD (%) |         Min .. Max | p50 ms | p99 ms |
| --------- | -----------: | ------: | -----: | -----------------: | -----: | -----: |
| Fastify   |       79,000 |  12,500 |   12.0 |   74,000 .. 96,000 |    0.0 |    0.0 |
| Hono      |       68,900 |   8,200 |    9.4 |   64,800 .. 81,000 |    0.0 |    0.0 |
| CelsianJS |       64,300 |   3,200 |    4.0 |   61,200 .. 67,700 |    0.0 |    0.0 |
| Express   |       19,800 |   2,000 |    8.6 |   16,200 .. 20,100 |    0.0 |    1.0 |

### Error handling

| Framework | Median req/s |  +/- CI | SD (%) |         Min .. Max | p50 ms | p99 ms |
| --------- | -----------: | ------: | -----: | -----------------: | -----: | -----: |
| Hono      |       75,000 |   5,000 |    5.4 |   68,600 .. 78,500 |    0.0 |    0.0 |
| Fastify   |       65,400 |   4,700 |    5.7 |   61,900 .. 70,500 |    0.0 |    0.0 |
| CelsianJS |       57,000 |   4,300 |    6.2 |   51,100 .. 60,100 |    0.0 |    0.0 |
| Express   |       19,300 |   2,400 |   10.7 |   14,900 .. 19,700 |    0.0 |    1.0 |

---

## CelsianJS vs Express (2026-12-08 run)

CelsianJS won **25 of 25** paired within-repetition comparisons against Express 5.3.0.

| Scenario             | Celsian / Express (medians) | Paired per-repetition ratios | Reps CelsianJS won |
| -------------------- | --------------------------: | ---------------------------- | -----------------: |
| JSON response        |                       2.87x | 3.23 3.68 2.93 2.58 3.34     |                5/5 |
| Route params         |                       3.13x | 3.36 3.69 3.10 3.11 3.06     |                5/5 |
| Middleware chain (5) |                       2.84x | 4.40 3.10 2.64 2.84 2.74     |                5/5 |
| JSON body parsing    |                       3.26x | 3.97 3.09 3.08 3.26 3.45     |                5/5 |
| Error handling       |                       2.95x | 3.95 2.76 3.10 2.89 2.88     |                5/5 |

---

## Per-repetition results (2026-12-08)

Slot is the framework's position in that repetition's shuffled order. `req/s` rounded to 100.

### JSON response (per repetition)

| Framework | Rep | Slot | req/s | p50 ms | p99 ms |
| --------- | --: | ---: | ----: | -----: | -----: |
| CelsianJS |   1 |    2 |  63,300 | 0.0 | 0.0 |
| CelsianJS |   2 |    2 |  86,000 | 0.0 | 0.0 |
| CelsianJS |   3 |    1 |  67,100 | 0.0 | 0.0 |
| CelsianJS |   4 |    1 |  61,700 | 0.0 | 0.0 |
| CelsianJS |   5 |    3 |  79,500 | 0.0 | 0.0 |
| Express   |   1 |    3 |  19,600 | 0.0 | 1.0 |
| Express   |   2 |    4 |  23,400 | 0.0 | 1.0 |
| Express   |   3 |    3 |  22,900 | 0.0 | 1.0 |
| Express   |   4 |    3 |  23,900 | 0.0 | 1.0 |
| Express   |   5 |    4 |  23,800 | 0.0 | 1.0 |
| Fastify   |   1 |    4 |  87,000 | 0.0 | 0.0 |
| Fastify   |   2 |    3 |  86,600 | 0.0 | 0.0 |
| Fastify   |   3 |    2 |  87,700 | 0.0 | 0.0 |
| Fastify   |   4 |    4 |  88,200 | 0.0 | 0.0 |
| Fastify   |   5 |    1 |  87,700 | 0.0 | 0.0 |
| Hono      |   1 |    1 |  85,200 | 0.0 | 0.0 |
| Hono      |   2 |    1 | 123,700 | 0.0 | 0.0 |
| Hono      |   3 |    4 |  84,200 | 0.0 | 0.0 |
| Hono      |   4 |    2 |  82,700 | 0.0 | 0.0 |
| Hono      |   5 |    2 |  83,800 | 0.0 | 0.0 |

### Route params (per repetition)

| Framework | Rep | Slot | req/s | p50 ms | p99 ms |
| --------- | --: | ---: | ----: | -----: | -----: |
| CelsianJS |   1 |    2 | 75,300 | 0.0 | 0.0 |
| CelsianJS |   2 |    2 | 84,400 | 0.0 | 0.0 |
| CelsianJS |   3 |    1 | 70,700 | 0.0 | 0.0 |
| CelsianJS |   4 |    1 | 71,300 | 0.0 | 0.0 |
| CelsianJS |   5 |    3 | 68,900 | 0.0 | 0.0 |
| Express   |   1 |    3 | 22,400 | 0.0 | 1.0 |
| Express   |   2 |    4 | 22,900 | 0.0 | 1.0 |
| Express   |   3 |    3 | 22,800 | 0.0 | 1.0 |
| Express   |   4 |    3 | 22,900 | 0.0 | 1.0 |
| Express   |   5 |    4 | 22,500 | 0.0 | 1.0 |
| Fastify   |   1 |    4 | 83,500 | 0.0 | 0.0 |
| Fastify   |   2 |    3 | 84,000 | 0.0 | 0.0 |
| Fastify   |   3 |    2 | 83,900 | 0.0 | 0.0 |
| Fastify   |   4 |    4 | 84,000 | 0.0 | 0.0 |
| Fastify   |   5 |    1 | 85,400 | 0.0 | 0.0 |
| Hono      |   1 |    1 | 81,700 | 0.0 | 0.0 |
| Hono      |   2 |    1 | 80,600 | 0.0 | 0.0 |
| Hono      |   3 |    4 | 82,300 | 0.0 | 0.0 |
| Hono      |   4 |    2 | 80,500 | 0.0 | 0.0 |
| Hono      |   5 |    2 | 80,200 | 0.0 | 0.0 |

### Middleware chain (5) (per repetition)

| Framework | Rep | Slot | req/s | p50 ms | p99 ms |
| --------- | --: | ---: | ----: | -----: | -----: |
| CelsianJS |   1 |    2 | 77,800 | 0.0 | 0.0 |
| CelsianJS |   2 |    2 | 70,600 | 0.0 | 0.0 |
| CelsianJS |   3 |    1 | 58,600 | 0.0 | 0.0 |
| CelsianJS |   4 |    1 | 63,400 | 0.0 | 0.0 |
| CelsianJS |   5 |    3 | 61,000 | 0.0 | 0.0 |
| Express   |   1 |    3 | 17,700 | 0.0 | 2.0 |
| Express   |   2 |    4 | 22,800 | 0.0 | 1.0 |
| Express   |   3 |    3 | 22,200 | 0.0 | 1.0 |
| Express   |   4 |    3 | 22,300 | 0.0 | 1.0 |
| Express   |   5 |    4 | 22,300 | 0.0 | 1.0 |
| Fastify   |   1 |    4 | 77,600 | 0.0 | 0.0 |
| Fastify   |   2 |    3 | 78,400 | 0.0 | 0.0 |
| Fastify   |   3 |    2 | 78,900 | 0.0 | 0.0 |
| Fastify   |   4 |    4 | 77,900 | 0.0 | 0.0 |
| Fastify   |   5 |    1 | 77,700 | 0.0 | 0.0 |
| Hono      |   1 |    1 | 70,800 | 0.0 | 0.0 |
| Hono      |   2 |    1 | 59,500 | 0.0 | 0.0 |
| Hono      |   3 |    4 | 68,500 | 0.0 | 0.0 |
| Hono      |   4 |    2 | 63,100 | 0.0 | 0.0 |
| Hono      |   5 |    2 | 60,800 | 0.0 | 0.0 |

### JSON body parsing (per repetition)

| Framework | Rep | Slot | req/s | p50 ms | p99 ms |
| --------- | --: | ---: | ----: | -----: | -----: |
| CelsianJS |   1 |    2 | 64,300 | 0.0 | 0.0 |
| CelsianJS |   2 |    2 | 61,200 | 0.0 | 0.0 |
| CelsianJS |   3 |    1 | 61,900 | 0.0 | 0.0 |
| CelsianJS |   4 |    1 | 64,600 | 0.0 | 0.0 |
| CelsianJS |   5 |    3 | 67,700 | 0.0 | 0.0 |
| Express   |   1 |    3 | 16,200 | 0.0 | 2.0 |
| Express   |   2 |    4 | 19,800 | 0.0 | 1.0 |
| Express   |   3 |    3 | 20,100 | 0.0 | 1.0 |
| Express   |   4 |    3 | 19,800 | 0.0 | 1.0 |
| Express   |   5 |    4 | 19,600 | 0.0 | 1.0 |
| Fastify   |   1 |    4 | 96,000 | 0.0 | 0.0 |
| Fastify   |   2 |    3 | 92,900 | 0.0 | 0.0 |
| Fastify   |   3 |    2 | 76,700 | 0.0 | 0.0 |
| Fastify   |   4 |    4 | 79,000 | 0.0 | 0.0 |
| Fastify   |   5 |    1 | 74,000 | 0.0 | 0.0 |
| Hono      |   1 |    1 | 72,400 | 0.0 | 0.0 |
| Hono      |   2 |    1 | 65,400 | 0.0 | 0.0 |
| Hono      |   3 |    4 | 68,900 | 0.0 | 0.0 |
| Hono      |   4 |    2 | 81,000 | 0.0 | 0.0 |
| Hono      |   5 |    2 | 64,800 | 0.0 | 0.0 |

### Error handling (per repetition)

| Framework | Rep | Slot | req/s | p50 ms | p99 ms |
| --------- | --: | ---: | ----: | -----: | -----: |
| CelsianJS |   1 |    2 | 58,900 | 0.0 | 0.0 |
| CelsianJS |   2 |    2 | 51,100 | 0.0 | 0.0 |
| CelsianJS |   3 |    1 | 60,100 | 0.0 | 0.0 |
| CelsianJS |   4 |    1 | 57,000 | 0.0 | 0.0 |
| CelsianJS |   5 |    3 | 55,600 | 0.0 | 0.0 |
| Express   |   1 |    3 | 14,900 | 0.0 | 2.0 |
| Express   |   2 |    4 | 18,500 | 0.0 | 2.0 |
| Express   |   3 |    3 | 19,400 | 0.0 | 1.0 |
| Express   |   4 |    3 | 19,700 | 0.0 | 1.0 |
| Express   |   5 |    4 | 19,300 | 0.0 | 1.0 |
| Fastify   |   1 |    4 | 70,500 | 0.0 | 0.0 |
| Fastify   |   2 |    3 | 61,900 | 0.0 | 0.0 |
| Fastify   |   3 |    2 | 62,200 | 0.0 | 0.0 |
| Fastify   |   4 |    4 | 68,300 | 0.0 | 0.0 |
| Fastify   |   5 |    1 | 65,400 | 0.0 | 0.0 |
| Hono      |   1 |    1 | 78,400 | 0.0 | 0.0 |
| Hono      |   2 |    1 | 75,000 | 0.0 | 0.0 |
| Hono      |   3 |    4 | 78,500 | 0.0 | 0.0 |
| Hono      |   4 |    2 | 68,600 | 0.0 | 0.0 |
| Hono      |   5 |    2 | 74,700 | 0.0 | 0.0 |

---

## Memory usage (isolated, n=1, 2026-12-08)

Each framework runs in its own fresh process (`benchmarks/mem.ts`), driven by an external autocannon client so the load generator's memory is not counted, then RSS and heap are read after a forced GC.

| Framework | RSS (MB) | Heap used (MB) |
| --------- | -------: | -------------: |
| Hono      |    118.6 |           18.4 |
| Fastify   |    123.2 |           20.9 |
| CelsianJS |    129.9 |           19.0 |
| Express   |    195.8 |           16.8 |

CelsianJS RSS dropped from `328.1 MB` in July 2026 to `129.9 MB`, putting it within 11 MB of Hono and Fastify and well below Express's `195.8 MB`. Because these are single-process `n=1` measurements, treat exact megabyte differences as indicative.

---

## Trustworthiness of this run

- **Machine load:** Load average was `15.29, 16.06, 17.73` at the start and `16.63, 16.83, 17.30` at the end across 32 CPUs.
- **Spread verdict:** The worst relative standard deviation across all 20 cells was **19.4%** (Hono JSON response). The harness printed `VERDICT: spread is too wide. These numbers are NOT publishable as precise claims.`
- **What is established:** CelsianJS's 25/25 paired wins over Express 5.3.0 (non-overlapping ranges across every scenario, with every CelsianJS minimum >2.5x every Express maximum) and the closure of the July 2026 error-handling and RSS gaps.
- **What is not established as an exact ratio:** Fine percentage differences among Fastify, Hono, and CelsianJS where 95% confidence intervals overlap.

---

## Methodology

`benchmarks/run.ts` enforces the following contract:

- **Process isolation.** Each framework server runs in its own child process (`benchmarks/server-runner.ts`, spawned per measurement), so no server shares a V8 heap, JIT state, or event loop with autocannon or another framework.
- **Readiness proved by the child.** The OS picks each server's port; the child prints `ready <port>`, and the harness polls `GET /json` until it answers 200 and verifies the child is still alive.
- **Audited warmup.** Every measured pass is preceded by a 2s discarded warmup pass against the same endpoint that verifies every response against the full response contract (status, exact body, `application/json`, `Content-Length`, no chunking/compression, no `Connection: close`, allowed header whitelist).
- **Repetition and statistics.** Every (framework, scenario) cell runs 5 times in a freshly shuffled framework order. The harness reports median, 95% CI of the mean (Student t, df = n-1), SD%, min..max, and p50/p99 latency, rounded to the nearest 100 req/s.
- **Hard failure on bad HTTP or fixture output.** Any socket error, timeout, reset, body mismatch, unexpected status, unanswered-request gap above 1 per connection, mismatched `NODE_ENV`, or post-ready stdout/stderr byte invalidates the run and suppresses all result tables.
- **Self-tests.** `benchmarks/test/` runs in `pnpm test` against all four real fixtures and broken loopback servers.

Configurable via `BENCH_REPS`, `BENCH_DURATION`, `BENCH_WARMUP`, `BENCH_CONNECTIONS`, and `--frameworks celsian,express`.

---

## History: July 2026 retraction and what changed

Before 2026-07-26, an earlier harness claimed CelsianJS was "1.25x to 2.3x faster than Express" without checking for errors, warming up V8, repeating passes, or isolating framework processes. When the harness was rewritten on 2026-07-26 (macOS Darwin, Apple M5 Max, Node v24.18.0, loaded machine with 34.1% worst SD), CelsianJS ranked last of all four frameworks (Express won 24 of 25 paired comparisons, and CelsianJS ran at `0.58x` Express on error handling with `328.1 MB` isolated RSS). We retracted the old claim publicly and kept the retraction live until the underlying runtime bottlenecks were fixed and verified on the rewritten, contract-enforced harness.

Between 0.7.0 and the 0.8.0 release candidate (`30b7e05`), the Node adapter fast path, route dispatch, error-response fast path, and lazy Web `Request` handling were rebuilt and verified against the stricter 2026-12-04 response contract (which also disables Express's `ETag` and `X-Powered-By` so all four fixtures emit identical headers). The 2026-12-08 results above replace the July 2026 snapshot.

## Known gaps in the harness

- Single machine, single Node version (`v22.23.5`), non-idle host load (`15.3-16.6` across 32 CPUs).
- 10 connections and 5s passes; high-concurrency and sustained-load soak behavior are tested separately (`benchmarks/soak.ts`).
- Four frameworks, five small-payload scenarios.
- Memory figures (`benchmarks/mem.ts`) are `n=1`.
