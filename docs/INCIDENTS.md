# Incident simulation and RCA (A15 + AI extension)

All drills were run on a local production-like stack (API + worker code + Python service + Postgres 16 + Redis) with synthetic demo data on 2026-12-18. Raw output with request ids: [`docs/evidence/incident-drills.txt`](evidence/incident-drills.txt). Nothing here was run against the live deployment.

| # | Scenario | Detect | Contain / recover | Result |
|---|---|---|---|---|
| 1 | Incorrect GPS position (Pune→Delhi jump, lat=123) | `gps_events_total{outcome="suspect"\|"rejected"}`, alert `GpsSuspectSpike`, history rows with `quality` | Bad points stored as `suspect` / rejected with reason; projection untouched | Position of MH12-RS-1001 unchanged |
| 2 | Delayed tracking (device buffered 40 min) | `gps_ingest_lag_seconds` (sum 2401 s for 2 events), alert `GpsTrackingDelayed` | Late point kept in history as `late`, not projected | Latest position stays the newest event |
| 3 | Route calculation failure (Python service stopped) | 503 `ROUTE_SERVICE_UNAVAILABLE` with requestId; two `analytics call failed` warn logs with the same requestId (retry once) | Manual assignment keeps working; restart service | Retry returned 201 |
| 4 | Queue backlog / Redis outage | `enqueue failed; the sweeper job will pick this up` log; notification row `UNDELIVERED` | API request still 200 (fail-fast producer); Redis restarted; sweeper re-enqueues | Sweeper found 10, delivered 10 (no worker was running locally, so the 9 seed notifications were in the backlog too) |
| 5 | Notification outage (mock SMS provider down) | `integration_calls_total{provider="sms",outcome="error"}`, alert `NotificationProviderDown`, `failed_jobs` after 5 attempts | Delivery throws → lease released → BullMQ exponential retry; `/admin/failed-jobs/{id}/replay` for dead letters | Test `notification outage` proves: not marked sent while down, sent once after recovery, retry after success = skipped |
| 6 | AI provider outage + unsafe tool proposal | `ai_requests` row `error / AI_UNAVAILABLE` (metadata only), `ai_requests_total{status="error"}`, alert `AiErrorRateHigh`; audit `ai.agent.blocked` | Safe 503, core `/shipments` 200; unsafe plan → `escalated`, nothing executed; kill switch `AI_ENABLED=false`; prompt rollback via `AI_PROMPT_*_VERSION` | Approvals intact; no tool executed |

## RCA report: delayed tracking made positions look "jumpy" (drill 2, written as a real incident)

**Summary.** A driver phone lost connectivity for ~40 minutes and then uploaded its buffered GPS points. In a naive "last received wins" design the map would jump back 40 minutes and the ETA would be wrong.

**Impact (simulated).** One vehicle (MH12-RS-1001). No data loss. Customers would have seen a stale position for 40 minutes.

**Timeline (UTC, 2026-12-18).** 05:17:13 buffered point received (`recordedAt` 40 min old) → stored `quality=late` → `gps_ingest_lag_seconds` p95 above 300 s → alert `GpsTrackingDelayed` would fire after 10 min.

**Root cause.** Network loss on the device (external). Contributing factor in many systems: projecting by arrival time. RouteSphere projects by **event time** with a forward-only upsert, so the root cause did not turn into wrong data.

**Detection.** Lag histogram + alert, `late` count in the fleet report (`late_ratio` per vehicle), history view.

**Remediation.** None needed for integrity. Operator action: confirm the device reconnected (fleet report `stale=false`).

**Preventive actions / tests.** CAPSTONE tests (`late`, concurrent out-of-order batches); alert thresholds in `infra/alerts.yml`; runbook below. Follow-up (not done): per-device clock-skew tracking.

## RCA report: AI provider outage (drill 6)
Root cause: upstream model provider returned 5xx (simulated by the mock switch). Impact: AI answers unavailable; zero impact on dispatch, tracking and delivery (verified 200). Detection: metrics + `ai_requests.error_code`. Recovery: bounded retries, optional fallback provider (`AI_FALLBACK_BASE_URL`), or `AI_ENABLED=false`. Data consistency: no agent step executed without approval (step table empty for blocked run). Preventive: `ai.test.ts` outage + fallback tests, eval gate in CI.

## Runbooks
### GPS looks wrong
1. `GET /tracking/vehicles/{id}/history?from=...` (audited) and check `quality`. 2. Many `suspect` → device GPS fault or clock skew; ask driver to restart the app. 3. Never edit `gps_events` (append-only); the projection self-heals on the next good point.
### Route calculation failing
1. `curl $ANALYTICS/ready` (Render: open the service URL `/health`). 2. Check `ANALYTICS_SERVICE_TOKEN` matches on both services. 3. Dispatch manually meanwhile.
### Queue backlog / notifications not arriving
1. Dispatcher board "Failed jobs" card; `GET /api/v1/admin/failed-jobs`. 2. Fix provider, then `POST /admin/failed-jobs/{id}/replay`. 3. If Redis was down, the worker sweeper re-enqueues undelivered rows every minute.
### AI misbehaving / cost spike
1. Look at `ai_requests` by `error_code` and `ai_tokens_total`. 2. `AI_ENABLED=false` (contain). 3. Roll back prompt with `AI_PROMPT_QA_VERSION=1.1.0`. 4. Re-run `npm run ai:eval` before re-enabling.
