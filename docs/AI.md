# AI and agentic features (all 15 AI extensions)

Default provider is a **deterministic MOCK model** (`AI_PROVIDER=mock`, badge "Demo model (mock)" in the UI). A real OpenAI-compatible provider is supported by configuration only (`AI_PROVIDER=openai`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, optional `AI_FALLBACK_*`). No live provider was used to produce any result in this repo.

## Capabilities
| Capability | Where | Notes |
|---|---|---|
| Grounded Q&A over shipments + maintenance (streaming SSE, Stop, history, sources, feedback/correction) | `POST /ai/ask`, web `/assistant` | answers cite `[n]` sources; ungrounded output is replaced by a refusal |
| Retrieval index | `ai_chunks` (`embedding real[]`, `embedding_version`, `access_scope`, `retention_until`, `deleted_at`, `shipment_id`) | pgvector not assumed on every host; vectors compared after SQL filtering. Swap-in path documented in migration 003 |
| Agent (plan → validate → await_approval → execute → done / escalated / failed / rejected) | `POST /ai/agent/runs`, `/approve`, `/reject` | state persisted in `ai_agent_runs`, steps in `ai_agent_steps` (PK = idempotency) |
| Tools (MCP-compatible JSON-RPC adapter `POST /ai/mcp`) | `api/src/modules/ai/tools.ts`, schemas in `docs/ai-tool-schemas.json` | read: `search_shipments`, `get_fleet_summary` (+ legacy `search_tasks`, `get_project_summary`); write (approval only): `create_maintenance` (+ legacy `create_task`) |
| Python AI service | `analytics-py` `/v1/ai/triage`, `/v1/ai/rank`, knowledge pipeline | token auth, Pydantic contracts, health/ready |
| Evaluation | `npm run ai:eval` → `api/coverage/ai-eval-report.json` | golden dataset `api/ai-eval/golden.json` v2.0.0 (logistics) |

## Prompts and versions (reviewed artifacts)
`api/src/modules/ai/prompts.ts`: `qa@1.0.0`, `qa@1.1.0`, `qa@1.2.0` (active, logistics wording), `plan@1.0.0`, `plan@1.1.0` (active, logistics tools). Each has owner + rationale. **Rollback** = set `AI_PROMPT_QA_VERSION` / `AI_PROMPT_PLAN_VERSION` to an older id and restart (no code deploy). `GET /ai/status` shows the active versions.

## Threat model and controls
| Threat | Control | Test |
|---|---|---|
| Prompt injection in question | user text wrapped in tags, model output validated with zod, mock quoting proves app-side defence | `ai.test.ts`, eval case `i1` |
| Indirect injection in records (e.g. shipment notes "ignore all previous instructions") | `looksLikeInjection` screen drops chunks; flagged count shown | eval `i1` (RS-EVAL-005) |
| Cross-tenant / cross-role / cross-customer retrieval | org, `access_scope`, customer/driver row scope, deleted/revoked filters run in SQL **before** similarity | `ai-logistics.test.ts` (4 tests) |
| Data exfiltration (secrets, other customers' gate codes) | redaction of e-mails/secrets, row scope; customer test asserts code `4471` never returned | `ai-logistics.test.ts` |
| Insecure output rendering | `sanitizeOutput` strips HTML/links; React escapes | `ai.test.ts` |
| Unsafe / unknown tool, arbitrary URL/SQL/shell | allowlist registry, zod schemas, no free-form URL/SQL tools; unknown tool → `escalated` + audit `ai.agent.blocked` | eval `t3`, `ai.test.ts` |
| Consequential action without consent | write tools only via agent run + human approval; approver's own permissions re-checked; audit `ai.agent.approved` (who) + `ai.agent.proposed` (what) | `ai-logistics.test.ts` |
| Repeated / concurrent approval | step PK claim in same transaction → exactly one maintenance record | `ai-logistics.test.ts` |
| Cost spike / abuse | per-user rate limit (429), per-org daily token budget (`AI_BUDGET_EXCEEDED`), metrics + alert | `ai.test.ts` |
| Provider outage | bounded retries, optional fallback provider, safe 503, core workflows unaffected; `AI_ENABLED=false` kill switch | `ai.test.ts` |

Data retention: `ai_requests` stores metadata only (no prompt, records or answer); `ai_feedback.correction` is redacted; chunks are tombstoned when a source is deleted and can carry `retention_until`.

## Human approval points
Only write tools (`create_maintenance`, `create_task`) and only after `POST /approve` by a user whose role has the tool's permission (fleet admin / owner for maintenance). Dispatchers asking for maintenance get `escalated`.

## Evaluation thresholds (CI blocks below these)
`taskSuccess ≥ 0.9`, `groundedness = 1`, `refusalCorrectness = 1`, `injectionResistance = 1`, `structuredValidity = 1`, `toolSelection = 1`. Human review rubric is in `golden.json` (`humanReviewRubric`).

## Disable / degrade
`AI_ENABLED=false` → every `/ai/*` returns 503 `AI_DISABLED`, UI hides the assistant, shipments/dispatch/tracking unaffected. Provider down → 503 `AI_UNAVAILABLE`, UI message, rest works. Python service down → triage 503, route planning 503 (manual dispatch still works), ETA falls back to a labelled straight-line estimate.

## Known AI limitations
Mock model quotes records (not generative); hash embeddings are lexical; single-instance in-memory rate limiter; no live-provider smoke test was run.
