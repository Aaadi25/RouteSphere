# Sample data (versioned, synthetic)

| File | Version | Purpose |
|---|---|---|
| `sample_data/route_request_v1.json` | v1 | Example input for `POST /v1/routes/optimize` (one stop exceeds capacity on purpose). |
| `sample_data/logistics_knowledge_v1.jsonl` | v1 | Input for the AI knowledge pipeline (`python -m analytics_core.cli knowledge ...`). Contains one duplicate, one empty row, one unsupported type and one malformed line on purpose. |
| `sample_data/tasks_sample.csv` | template | Legacy template analytics sample (kept for the template's analytics tests). |

Provenance: every row was written by hand for this project. Addresses are public Pune locality names with made-up
house details; people, plates, e-mails (`*.example.test`) and shipments are fictional. No real customer data.

Pipeline steps (knowledge.py): JSON parse + typed validation (rejects file), whitespace normalisation, e-mail redaction,
empty-content skip, de-duplication by content hash, chunking (500 chars), deterministic hash embedding (swap for a real
embedder), batch writing with a checkpoint so a crashed run resumes without duplicating batches.

Limitations: hash embeddings are lexical, not semantic; the sample is tiny (for reproducibility, not quality claims).
