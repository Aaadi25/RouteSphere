# Capstone: late, out-of-order and duplicate GPS updates

**Requirement (brief §7):** GPS updates may arrive late, out of order, or more than once. Preserve event history while calculating a trustworthy latest location and shipment status.

## Design
1. **History is never lost.** Every distinct event is inserted into `gps_events` (append-only trigger blocks UPDATE/DELETE). Each row stores device time `recorded_at`, server time `received_at` and a `quality` (`ok`, `late`, `suspect`).
2. **Duplicates are a no-op.** `UNIQUE(org_id, vehicle_id, event_id)`; the service checks first and the insert uses `ON CONFLICT DO NOTHING`, so retries and concurrent duplicates both end with one row.
3. **Latest position only moves forward in event time.** `vehicle_positions` is a projection updated with `ON CONFLICT ... DO UPDATE ... WHERE vehicle_positions.recorded_at < EXCLUDED.recorded_at`. A late event is stored as `late` but never projected, so "last received" never beats "most recent".
4. **Trustworthy:** impossible coordinates (out of range, 0/0) and timestamps more than 5 min in the future are rejected with a reason; a jump implying > 200 km/h from the current position is stored as `suspect` and not projected.
5. **Per-vehicle serialisation:** each event is processed in its own transaction holding `SELECT ... FOR UPDATE` on the vehicle row; inside a batch events are applied in device-time order.
6. **Shipment status uses the same idea:** status events carry an `eventId` (idempotent) and `occurredAt`; an event older than the last applied status (`status_at`) is stored with `applied=false, reason='stale'` and never regresses the status. Illegal transitions are rejected in code and by a DB trigger.
7. **ETA** is recomputed only from projected (trusted) positions.

## Proof (automated tests)
`api/test/logistics.test.ts` → describe `CAPSTONE` (5 tests) and `status state machine + idempotent events`:
- shuffled batch → all accepted in event-time order; late event → `late`; duplicate → `duplicate`; latest = newest event; history has 4 rows, no duplicates;
- 4 concurrent overlapping batches (12 distinct events, 30 deliveries) → exactly 12 rows and latest = newest (`c11`);
- impossible coordinates / future timestamps rejected; Pune→Delhi in 1 minute flagged `suspect`, projection unchanged;
- DELETE on `gps_events` fails (append-only);
- stale status event stored but not applied; duplicate status event is a no-op; DB trigger rejects `created → delivered`.

The same rules are implemented as pure functions in `analytics-py/analytics_core/tracking.py` and tested in `tests/test_logistics.py` (arrival-order stream projection).

## Evaluator drill (reproduce → inspect → fix → regression test)
1. Reproduce: send an older point after a newer one (`POST /tracking/gps`) and watch `/tracking/positions` (unchanged) and `/tracking/vehicles/{id}/history` (row with `quality=late`).
2. Inspect: `SELECT event_id, recorded_at, received_at, quality FROM gps_events WHERE vehicle_id=... ORDER BY received_at;` metrics `gps_events_total{outcome}` and `gps_ingest_lag_seconds`; logs carry `requestId`.
3. Fix pattern: any new rule goes into `ingestOne()` inside the vehicle lock, and the matching pure function in `tracking.py`.
4. Regression test: add a case next to the CAPSTONE tests; CI blocks the merge until it passes.
