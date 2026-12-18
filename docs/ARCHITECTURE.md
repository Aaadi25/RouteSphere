# RouteSphere architecture

## Services and data ownership

| Service | Tech | Owns | Does not own |
|---|---|---|---|
| `web` | Next.js App Router, TypeScript, Tailwind, TanStack Query, zod | UI, BFF (`/api/proxy`, httpOnly cookies, CSRF origin check) | Any business rule (re-checked by the API) |
| `api` | Node 22, Express 5, zod, pg (SQL, no ORM) | System of record: users, orgs, memberships, shipments, stops, status events, GPS history + latest positions, vehicles, drivers, warehouses, maintenance, route plans, POD, audit, notifications, AI chunks/requests/agent runs | Route algorithm, ETA maths, fleet report maths |
| `worker` | BullMQ on Redis | Notification delivery (mail + MOCK SMS), delay detection every 5 min, sweeper | Nothing persistent of its own (reads/writes Postgres) |
| `analytics-py` | FastAPI, Pydantic, pytest | Stateless computations: route optimisation, GPS projection, ETA, fleet report, AI triage/rank, knowledge pipeline | No database; receives only data the API already authorised |
| PostgreSQL 16 | | Single source of truth | |
| Redis 7 | | Queues, realtime fan-out (optional: the app works without it) | |

ORM decision: plain parameterised SQL through `pg`. Reasons: row locks (`FOR UPDATE`), conditional upserts (`ON CONFLICT ... WHERE`) and DB triggers are central to the capstone and are clearer in SQL; zod validates every input at the edge.

## Architecture diagram

```mermaid
flowchart LR
  U[Browser: dispatcher / driver / warehouse / customer / fleet admin] -->|HTTPS| W[web: Next.js + BFF]
  D[Driver app or device GPS feed - simulated] -->|HTTPS JSON + JWT| A
  W -->|/api/proxy, Bearer JWT| A[api: Express REST /api/v1]
  A -->|SQL| P[(PostgreSQL)]
  A -->|enqueue| R[(Redis / BullMQ)]
  R --> K[worker: notifications, delay detection]
  K --> P
  K -->|MOCK SMS / mail| X[Mock providers]
  A -->|X-Service-Token, timeout + retry| Y[analytics-py: FastAPI route + tracking + AI]
  A -->|MOCK geocoder / label| X
  A -->|optional OpenAI-compatible| L[LLM provider - mock by default]
```

## Database ER diagram (domain tables)

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : joins
  organizations ||--o{ warehouses : has
  organizations ||--o{ vehicles : has
  memberships ||--o| drivers : "is (role driver)"
  vehicles ||--o| drivers : "driven by (unique)"
  warehouses ||--o{ shipments : origin
  memberships ||--o{ shipments : "customer"
  drivers ||--o{ shipments : assigned
  vehicles ||--o{ shipments : carries
  route_plans ||--o{ shipments : sequences
  vehicles ||--o{ route_plans : for
  shipments ||--o{ shipment_stops : has
  shipments ||--o{ shipment_events : "status history (append)"
  shipments ||--o| delivery_proofs : "POD (unique)"
  vehicles ||--o{ maintenance_records : has
  vehicles ||--o{ gps_events : "raw history (append-only)"
  vehicles ||--o| vehicle_positions : "latest (forward-only)"
  organizations ||--o{ ai_chunks : "retrieval index"
  organizations ||--o{ audit_logs : "append-only"
```

Key constraints: composite FKs `(org_id, id)` everywhere (no cross-tenant links), `UNIQUE(org_id, vehicle_id, event_id)` on `gps_events`, `UNIQUE(org_id, shipment_id, event_id)` on `shipment_events`, `UNIQUE(org_id, shipment_id)` on `delivery_proofs`, one driver per vehicle (partial unique index), `CHECK` ranges on lat/lng/weight/capacity, a trigger that enforces the shipment state machine, and append-only triggers on `gps_events`, `audit_logs`, `activity_events`. Indexes follow the queries: status lists, driver/customer scoping, active load per vehicle, late detection (`window_end` partial index), GPS by vehicle + time.

## Data flow

```mermaid
flowchart TB
  G[GPS batch POST /tracking/gps] --> V{zod + range checks}
  V -- impossible / future --> RJ[rejected with reason]
  V --> LK[lock vehicle row]
  LK --> DU{eventId seen?} -- yes --> DP[duplicate: no-op]
  DU -- no --> Q{older than latest? jump > 200 km/h?}
  Q -- older --> LT[store quality=late]
  Q -- jump --> SU[store quality=suspect]
  Q -- ok --> OK[store quality=ok] --> PR[upsert vehicle_positions WHERE newer] --> ETA[refresh ETA of moving shipments]
  ETA --> DL[worker: detect delays every 5 min] --> N[notifications dedupe key] --> Q2[BullMQ retry -> failed_jobs]
```

## Sequence: driver marks a delivery

```mermaid
sequenceDiagram
  participant Dr as Driver (web)
  participant W as web BFF
  participant A as api
  participant DB as Postgres
  participant Q as worker
  Dr->>W: POST proof {recipientName}
  W->>A: POST /shipments/{id}/proof (Bearer)
  A->>DB: BEGIN · SELECT shipment FOR UPDATE (scoped to driver)
  A->>DB: INSERT delivery_proofs · UPDATE status=delivered · INSERT shipment_events · INSERT audit_logs · INSERT notification (dedupe)
  A->>DB: COMMIT
  A-->>Q: enqueue notification (after commit)
  Q->>DB: claim lease -> send mail + MOCK SMS -> delivered_at
  A-->>W: 201 {data, meta.proofId}
```

## Sequence: AI request (ask / agent)

```mermaid
sequenceDiagram
  participant U as User
  participant A as api /ai
  participant R as retrieval (ai_chunks)
  participant M as model provider (mock or OpenAI-compatible)
  participant T as tools
  U->>A: POST /ai/ask or /ai/agent/runs (JWT, rate limit, budget)
  A->>R: tenant + role + row-scope + deleted filters in SQL, then similarity
  R-->>A: authorised chunks only (injection-screened)
  A->>M: versioned prompt + <doc> context (redacted)
  M-->>A: JSON (validated with zod)
  alt agent plan
    A->>A: validate each step: allowlist, schema, per-step permission
    A-->>U: awaiting_approval (write tools) / escalated (unsafe)
    U->>A: approve
    A->>T: execute step in a transaction · step PK = idempotency
  end
  A-->>U: answer + citations + disclaimer, or plan + results · ai_requests metadata logged
```

## Concurrency decisions

| Operation | Control |
|---|---|
| Assign shipment | Optimistic version on the shipment (409 VERSION_CONFLICT) + `SELECT ... FOR UPDATE` on the vehicle so concurrent capacity checks serialise |
| Status events | Row lock on the shipment, idempotent `eventId`, stale-event guard (`occurredAt < status_at`) |
| GPS ingest | Row lock per vehicle, unique `(vehicle, eventId)`, forward-only projection `ON CONFLICT ... WHERE recorded_at < EXCLUDED.recorded_at` |
| POD / label / maintenance | Unique constraints + replay of the stored result |
| Delay detection | `UPDATE ... WHERE NOT is_delayed` + notification dedupe key, safe to run concurrently |
| Agent steps | `(run_id, step_index)` primary key claimed in the same transaction as the write |
