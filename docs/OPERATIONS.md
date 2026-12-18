# Deployment and operations (A09, A11, A14)

## Environments
| Env | How | Config |
|---|---|---|
| local | `docker compose up -d postgres redis` + `npm run dev` / uvicorn, or `docker compose --profile app up -d --build` | `.env` from `.env.example` |
| CI | GitHub Actions `ci.yml` (Postgres 16 + Redis service containers) | env in workflow, no secrets |
| production-like (live) | Render (3 Docker web services) + Neon Postgres | Render environment variables (never in git) |
| self-host option | `docker-compose.prod.yml` + Caddy (auto HTTPS) | `.env.prod` |

## Live deployment (Neon + Render)
1. **Neon**: create project `routesphere`. Use the **direct** URL for migrations and the **pooled** URL for the app, both with `?sslmode=require` and without `channel_binding`. The database is not publicly exposed beyond Neon's TLS endpoint with credentials.
2. **Render** (New → Web Service → repo, Runtime Docker), one per folder:
   - `routesphere-api`: Root `api`. Env: `DATABASE_URL` (pooled), `JWT_ACCESS_SECRET` (32+ random chars), `CORS_ORIGIN` = web URL, `APP_URL` = web URL, `WEBHOOK_SIGNING_SECRET`, `S3_ENDPOINT=http://localhost:9000`, `ANALYTICS_SERVICE_URL` = analytics URL, `ANALYTICS_SERVICE_TOKEN`, `AI_PROVIDER=mock`.
   - `routesphere-analytics`: Root `analytics-py`. Env: `ANALYTICS_SERVICE_TOKEN` (same value).
   - `routesphere-web`: Root `web`. Env: `API_URL` = api URL.
3. Migrate + seed from your PC (PowerShell): `$env:DATABASE_URL="<neon direct url>"; cd api; npm run migrate` then `$env:API_URL="https://<api>.onrender.com"; npm run seed`.
4. Free Render services sleep: open `/health` of each first.

**HTTPS:** Render terminates TLS with managed certificates on `*.onrender.com` (HTTP redirects to HTTPS); Neon only accepts TLS. Evidence: browser padlock screenshot + `curl -I https://<api>/health`. Self-host: Caddy obtains Let's Encrypt certs automatically (`infra/Caddyfile`).

**Secrets / map keys:** no real map provider is used (MOCK geocoder, schematic SVG map), so there is no map key to leak. If one is added it must be a server-side env var used only by the API (never `NEXT_PUBLIC_*`), restricted by referrer/IP at the provider.

**Network access:** Postgres/Redis bound to 127.0.0.1 locally and on an internal network in compose prod; only Caddy publishes ports. Python service requires `X-Service-Token` (constant-time compare). `/metrics` can be protected with `METRICS_TOKEN`.

## Monitoring
- Health: `/health` (liveness) and `/ready` (DB reachable) on API; `/health`, `/ready` on Python.
- Metrics: `/metrics` (Prometheus): HTTP rate/latency/status, `gps_events_total{outcome}`, `gps_ingest_lag_seconds`, `shipment_status_events_total`, `shipments_delayed`, `integration_calls_total{provider,outcome}`, AI (`ai_requests_total`, latency, tokens, fallbacks, budget blocks, retrieval score, tool calls).
- Alerts: `infra/alerts.yml` (API errors, AI error/latency/fallback/budget/retrieval/unsafe tools, GPS lag, suspect spike, delayed shipments, SMS outage, route service down).
- Logs: pino JSON with `requestId` on every line; Python logs carry request id; no secrets or prompt text logged.

## AI cost / latency budget
p95 latency budget 5 s (`AiLatencyP95High`), per-org daily token budget `AI_DAILY_TOKEN_BUDGET=200000` (429 when exceeded, alert `AiBudgetExhausted`), per-user 20 req/min.

## Backups
- Neon: point-in-time restore (provider feature) + logical dump with `infra/backup-url.sh` (dump + restore into a scratch DB + row-count comparison). Evidence: [`docs/evidence/backup-restore.txt`](evidence/backup-restore.txt) (local run, all 8 table counts match).
- Self-host: `infra/backup.sh` nightly + `infra/restore-verify.sh`.

## Graceful shutdown
API closes the HTTP server and pool on SIGTERM; worker finishes the in-flight job; BullMQ retries un-acked jobs after restart.
