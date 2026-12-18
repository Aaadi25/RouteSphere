# RouteSphere – Smart Logistics and Fleet Tracking Platform

RouteSphere is a multi-tenant logistics platform. It covers shipments, dispatch, driver tasks, a warehouse view, fleet and maintenance, GPS tracking on an append-only event store, route optimization in Python, and a governed AI assistant and agent. All data is synthetic. Mocks are labelled **MOCK** in the code, the UI and the docs.

| Part | Folder | Stack |
|---|---|---|
| Web | `web/` | Next.js 15 App Router, TypeScript, Tailwind, TanStack Query, zod, BFF proxy with httpOnly cookies |
| API + worker | `api/` | Express 5, TypeScript, PostgreSQL (`pg`, SQL migrations), zod, BullMQ/Redis, pino, prom-client |
| Tracking & route service | `analytics-py/` | FastAPI, Pydantic, pytest, ruff |
| Data | – | PostgreSQL 16, Redis 7 |

Docs:
- [Architecture, ER, data flow and sequence diagrams](docs/ARCHITECTURE.md)
- [Capstone](docs/CAPSTONE.md)
- [AI](docs/AI.md)
- [Incidents, RCA and runbooks](docs/INCIDENTS.md)
- [Operations and deploy](docs/OPERATIONS.md)
- [Git workflow](docs/GIT.md)
- [Test report](docs/TEST-REPORT.md)
- OpenAPI spec: `api/openapi.yaml` (also served at `/api/docs`)
- Postman collection: `docs/RouteSphere.postman_collection.json`
- Screenshots: `docs/screenshots/`
- Windows step-by-step guide: [RUN.md](RUN.md)

## Prerequisites
Node 22, Python 3.11+, Docker Desktop (for Postgres and Redis, or for the whole stack), and Git.

## Environment
Copy `.env.example` to `.env` and replace every `CHANGE_ME`. Never commit `.env`.

Important keys:
- `DATABASE_URL`
- `REDIS_URL` (optional; jobs fall back to the DB queue)
- `JWT_ACCESS_SECRET`
- `WEBHOOK_SIGNING_SECRET`
- `ANALYTICS_SERVICE_URL` and `ANALYTICS_SERVICE_TOKEN`
- `AI_PROVIDER=mock` and `AI_ENABLED`
- `AI_PROMPT_VERSION_QA` and `AI_PROMPT_VERSION_PLAN`
- `MOCK_PROVIDER_LIMIT_PER_MIN`
- `SEED_PASSWORD`

## Migrations, seed and local run
```bash
docker compose up -d postgres redis
cd api && npm ci && npm run migrate && npm run dev        # http://localhost:4000 (worker: npm run worker)
cd analytics-py && pip install -r requirements.txt && uvicorn service.main:app --port 8000
cd web && npm ci && npm run dev                            # http://localhost:3000
cd api && npm run seed                                     # needs the API running
```
To run the whole stack in containers, use `docker compose up --build`. It starts postgres, redis, migrate, api, worker, analytics and web, with health checks and volumes.

## Demo logins (synthetic, created by `npm run seed`)
Every user has the password `Demo-Passw0rd-2026!` (or your `SEED_PASSWORD`).

| Role | Email |
|---|---|
| Owner / admin | owner@routesphere.test |
| Dispatcher | dispatcher@routesphere.test |
| Driver | driver@routesphere.test (driver2@routesphere.test also exists) |
| Warehouse operator | warehouse.operator@routesphere.test |
| Customer | customer@routesphere.test |
| Fleet administrator | fleet.admin@routesphere.test |
| Auditor (read only) | auditor@routesphere.test |

## Test (exact CI commands)
```bash
cd api && npm ci && npm run typecheck && npm run migrate && npm test && npm run ai:eval
cd web && npm ci && npm run typecheck && npm run lint && npm test && npm run build
cd analytics-py && pip install -r requirements.txt && ruff check . && pytest -q
python analytics-py/benchmark_routes.py     # route benchmark
```
Latest results from real runs in the build sandbox:
- API: 135 tests passed.
- Web: 31 tests passed.
- Python: 35 tests passed.
- AI eval: every metric scored 1.0.

Docker builds, browser e2e and coverage were **Not run** here. See the [Test report](docs/TEST-REPORT.md).

## Deploy (Neon + Render)
1. Create a Neon Postgres database. Use the direct URL for migrations and the pooled URL for the app, both with `?sslmode=require`.
2. Create three Render web services from the Dockerfiles: `api`, `web` and `analytics-py`. Render provides HTTPS automatically.
3. Run the migrations and the seed from your PC with the Neon direct URL.

Full steps are in [docs/OPERATIONS.md](docs/OPERATIONS.md) and [RUN.md](RUN.md). For backups, `infra/backup-url.sh` takes a dump and verifies the restore. Evidence is in `docs/evidence/backup-restore.txt`.

## Coverage matrix
Status key:
- **Done**: implemented and tested here.
- **Mock**: works against a labelled mock.
- **Not done**: not delivered.

| # | Assessment / extension | Status | Proof |
|---|---|---|---|
| A01 | Logistics frontend: dispatch list and map, driver tasks, warehouse, fleet, customer tracking, role-based nav, loading/empty/error states | Done | `web/src/app/orgs/[orgId]/*`, `web/test/ui.test.tsx`, screenshots |
| A01-AI | AI-assisted UX: assistant with sources linked to shipments, streaming, refusal | Done (Mock provider) | `web/src/app/orgs/[orgId]/assistant`, `web/test/assistant.test.tsx` |
| A02 | Backend APIs: shipments, assignment, status events, POD, labels, fleet, dispatch, pagination, versioning (409) | Done | `api/src/modules/logistics`, `api/test/logistics.test.ts` |
| A02-AI | LLM APIs and orchestration: ask, stream, budget, rate limit, fallback, retries | Done (Mock provider) | `api/src/modules/ai`, `api/test/ai.test.ts` |
| A03 | Database: constraints, composite tenant FKs, state trigger, append-only GPS, indexes, migrations | Done | `api/migrations/004_logistics.sql`, ER diagram in ARCHITECTURE.md |
| A03-AI | AI-ready model and retrieval: `ai_chunks`, filters applied in SQL before similarity, re-index, tombstones | Done (hash embeddings, Mock) | `api/src/ai/indexer.ts`, `api/test/ai-logistics.test.ts` |
| A04 | Location and role security: drivers see only assigned shipments, customers see only their own (with rounded positions), history needs a permission, 7-day window, every read audited | Done | `tracking.service.ts`, security tests in `logistics.test.ts` |
| A04-AI | AI security: tenant/role/row scope, injection screening, PII redaction, approval for writes | Done | `docs/AI.md`, `ai-logistics.test.ts` |
| A05 | Python route optimization: nearest-feasible + 2-opt, capacity, time windows, benchmark | Done | `analytics_core/routing.py`, `tests/test_logistics.py`, `benchmark_routes.py` |
| A05-AI | Python knowledge pipeline: validate, dedupe, chunk, idempotent rerun | Done | `analytics_core/knowledge.py`, `DATA.md` |
| A06 | FastAPI tracking service: projection, ETA, fleet report, token auth | Done | `service/main.py`, pytest |
| A06-AI | FastAPI model and retrieval service: triage, schemas, failure handling | Done (Mock) | `service/main.py`, pytest |
| A07 | Dispatch and event engine: idempotent, stale-safe status events, delay detection job, notification dedupe, retries | Done | `dispatch.service.ts`, `worker.ts`, tests |
| A07-AI | Stateful agent: plan, approve, execute; a concurrent double approval creates 1 record | Done (Mock) | `agent.service.ts`, `ai-logistics.test.ts` |
| A08 | Integrations: geocoder, carrier label and SMS, each idempotent, rate-limited and with a failure switch | Mock | `api/src/integrations/logistics.ts`, tests |
| A08-AI | Tool calling and MCP adapter: `search_shipments`, `get_fleet_summary`, `create_maintenance` | Done (Mock) | `api/src/ai/tools.ts`, `docs/ai-tool-schemas.json` |
| A09 | Docker stack: all services, health checks, volumes, non-root | Done; build Not run here | `docker-compose*.yml`, Dockerfiles, `docs/evidence/docker-build.txt` |
| A09-AI | Containerized AI config: provider and flags externalized, mock by default | Done | `.env.example`, compose files |
| A10 | Git collaboration: branches, protected main, tags, PR template | Done as process docs; you create the commit history when you push | `docs/GIT.md`, `.github/` |
| A10-AI | Versioned prompts, tool schemas and eval data | Done | `api/src/ai/prompts.ts` (qa 1.2.0, plan 1.1.0), `golden.json` v2.0.0 |
| A11 | CI/CD: lean blocking CI, gated deploy | Done; Actions run happens after your push | `.github/workflows/ci.yml`, `deploy.yml` |
| A11-AI | AI quality gates: `ai:eval` blocks when below thresholds | Done | `npm run ai:eval` |
| A12 | Tracking and dispatch testing: unit, integration, concurrency, failure paths | Done | `docs/TEST-REPORT.md` |
| A12-AI | AI eval, safety and regression | Done (Mock) | `api/ai-eval/golden.json`, `ai-eval.test.ts` |
| A13 | API docs: OpenAPI (76 paths) and Postman (93 requests) | Done | `api/openapi.yaml`, `openapi.test.ts`, Postman file |
| A13-AI | AI, agent and tool API docs | Done | OpenAPI AI tag, `docs/AI.md`, tool schemas |
| A14 | Deployment: HTTPS, monitoring, backups, alerts | Done in config; live URL comes after you deploy | `docs/OPERATIONS.md`, `infra/`, `/metrics` |
| A14-AI | AI observability: latency, cost and fallback metrics, flags, prompt rollback | Done | `metrics.ts`, `docs/OPERATIONS.md` |
| A15 | Incident simulation: wrong GPS, delayed tracking, route failure, queue backlog, notification outage, plus RCA | Done (live drills) | `docs/INCIDENTS.md`, `docs/evidence/incident-drills.txt` |
| A15-AI | Agentic incident response: AI outage, unsafe tool call blocked and audited | Done | drill 6 in `docs/INCIDENTS.md` |
| Capstone | Real-time GPS: duplicate, out-of-order, late and impossible points; the projection never regresses | Done | `docs/CAPSTONE.md`, 5 capstone tests |
| Sec 8 | Non-functional: security, reliability, performance, accessibility, observability, integrity | Done | ARCHITECTURE.md, tests |
| Sec 9 | Submission package | Done except the live URL, the Actions run and the demo video, which need your deploy, push and recording | this README |

## Known limitations
- AI uses a deterministic **mock** provider and hash embeddings. No real model was evaluated.
- The geocoder, carrier label and SMS providers are **mocks**.
- The map is a schematic SVG that uses straight-line (haversine) distances, not road routing.
- Route optimization is a heuristic (max 50 stops) and is not guaranteed to be optimal.
- The rate limiter is in memory, so each instance has its own limit.
- The template's generic projects/tasks backend modules remain for the workflow, agent and template tests, but they are hidden from the UI.
- Docker image builds, browser e2e (`web/e2e`, a manual workflow) and coverage % were **Not run** in the build sandbox. GitHub Actions runs the Docker build after you push.
- Free Render services sleep, so the first request can take about 50 seconds.
