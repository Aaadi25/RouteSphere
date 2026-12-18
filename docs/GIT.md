# Git collaboration (A10 + AI extension)

Workflow: `main` is protected; work on `feature/<topic>` branches, open a PR using `.github/pull_request_template.md`, CI must be green, 1 review (CODEOWNERS) before merge, squash merge. Releases are tagged `vMAJOR.MINOR.PATCH` with notes.

Setup on GitHub (owner does this once): Settings → Branches → Add rule for `main`: require a pull request (1 approval), require status checks `api`, `web`, `analytics`, `docker-build`, block force pushes. Issues use the templates in `.github/ISSUE_TEMPLATE`.

Suggested branch / PR history for this project:
| Branch | PR scope | Review focus |
|---|---|---|
| `feature/logistics-schema` | migration 004, roles | constraints, indexes, tenant FKs |
| `feature/gps-capstone` | tracking service + tests | ordering, idempotency, locks |
| `feature/route-optimizer` | Python routing + benchmark | **route logic review**: constraints, limitations, complexity |
| `feature/logistics-ui` | web pages + theme | a11y, role nav |
| `feature/ai-logistics` | prompts 1.2.0 / plan 1.1.0, tools, golden v2 | prompt review (below) |
| `docs/submission` | docs, diagrams, Postman | accuracy |

Release tags: `v1.0.0` (first deploy), `v1.1.0` (capstone + AI logistics). Command: `git tag -a v1.0.0 -m "RouteSphere first deploy"; git push origin v1.0.0`.

## Prompts, tool schemas and eval data are reviewed artifacts
- Stored in git: `api/src/modules/ai/prompts.ts` (id, version, owner, rationale), `api/src/modules/ai/tools.ts` (+ exported `docs/ai-tool-schemas.json`), `api/ai-eval/golden.json` (versioned), model config in env (`AI_MODEL`, `AI_PROMPT_*_VERSION`), secrets only in the host's env.
- PR checklist for prompt changes: behaviour (before/after examples), security (injection / data exposure), cost (tokens), regression (`npm run ai:eval` output attached).
- Before/after example (qa 1.1.0 → 1.2.0): Q "Which loading dock needs a forklift?" — 1.1.0 wording referred to a "project-management workspace"; 1.2.0 names shipments/vehicles/maintenance so the model is told what the records are. Eval result unchanged at 100% on golden v2.0.0 (mock model).
- Local evaluation: `cd api; npm run ai:eval` (needs Postgres). Rollback: set `AI_PROMPT_QA_VERSION=1.1.0` and/or `AI_PROMPT_PLAN_VERSION=1.0.0` and restart; old versions stay in `prompts.ts`.
