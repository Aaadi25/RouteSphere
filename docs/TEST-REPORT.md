# Test report

Run in the build sandbox on 2026-12-18 with the exact CI commands from `.github/workflows/ci.yml` (fresh Postgres 16 database, Redis 7, Node 22, Python 3.13 locally / 3.11 in CI). Raw logs are summarised below; numbers are copied from the runner output, nothing estimated. GitHub Actions results will appear on the repository's Actions tab after the first push (not run yet at the time of writing).

| Suite | Command | Result |
|---|---|---|
| API typecheck | `npm run typecheck` | pass |
| API migrations (fresh DB) | `npm run migrate` | 001, 002, 003, 004_logistics applied |
| API tests (Vitest + Supertest, real Postgres/Redis) | `npm test` | **13 files, 135 tests passed** |
| AI evaluation gate | `npm run ai:eval` | 1 passed; metrics below |
| Web typecheck / lint | `npm run typecheck`, `npm run lint` | pass, "No ESLint warnings or errors" |
| Web tests (Vitest + React Testing Library) | `npm test` | **3 files, 31 tests passed** |
| Web production build | `npm run build` | compiled successfully |
| Python lint | `ruff check .` | All checks passed |
| Python tests (pytest + FastAPI TestClient/HTTPX) | `pytest -q` | **35 passed** |
| Docker images | `docker build ./api ./web ./analytics-py` | Not verified here (sandbox blocks apk/pip mirrors), see `docs/evidence/docker-build.txt`. Runs in GitHub Actions. |
| Browser e2e (Playwright `web/e2e`) | manual workflow `e2e.yml` | Not run |
| Coverage % | `npm run test:cov` | Not run |

## API tests by file
| File | Tests | Covers |
|---|---|---|
| `logistics.test.ts` | 21 | shipments CRUD/validation, lifecycle + POD, state machine (code + DB trigger), idempotent/stale status events, concurrent assignment (1×200 + 1×409), concurrent capacity, delay detection idempotency, **CAPSTONE GPS** (5), driver/customer/location security (3), maintenance idempotency, mock label/outage/rate-limit, route service down, board/dashboard, notification outage + retry |
| `ai-logistics.test.ts` | 6 | retrieval: customer row scope, managers-only maintenance, other tenant, deleted/tombstoned, re-index on change; agent approval + concurrent double approval = 1 record + audit; per-step permission; MCP row scope |
| `ai.test.ts` | 31 | template AI: streaming, citations, injection, redaction, budget, rate limit, fallback, provider retries, feature flag, MCP |
| `ai-eval.test.ts` | 1 | golden dataset v2.0.0 thresholds |
| others (template core) | 76 | auth/refresh/revocation, tenancy/RBAC, jobs/failed jobs/Redis outage, webhooks, concurrency, realtime, OpenAPI contract (every documented route exists) |

## AI evaluation (mock provider, golden v2.0.0)
taskSuccess 1.0 · groundedness 1.0 · refusalCorrectness 1.0 · injectionResistance 1.0 · structuredValidity 1.0 · toolSelection 1.0 · avg latency 9 ms (mock, in-process). Thresholds in `api/ai-eval/golden.json`. A real model was not evaluated.

## Python benchmarks (real runs)
`python benchmark_routes.py 50 5` → avg 408.9 ms, max 548.6 ms per 50-stop plan, 54.4% shorter than input order.
`python benchmark_routes.py 20 5` → avg 17.1 ms, 67.4% shorter than input order.
