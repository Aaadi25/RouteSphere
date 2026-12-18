"""Generate docs/RouteSphere.postman_collection.json from api/openapi.yaml (run: python tools/openapi_to_postman.py)."""
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
spec = yaml.safe_load((ROOT / "api" / "openapi.yaml").read_text())
folders: dict[str, list] = {}
for path, item in spec["paths"].items():
    for method, op in item.items():
        if not isinstance(op, dict):
            continue
        url = "{{baseUrl}}" + path.replace("{orgId}", "{{orgId}}").replace("{id}", "{{id}}").replace("{vehicleId}", "{{vehicleId}}")
        for k in ("taskId", "projectId", "teamId", "userId", "runId", "report"):
            url = url.replace("{" + k + "}", "{{" + k + "}}")
        req = {"method": method.upper(), "header": [{"key": "Content-Type", "value": "application/json"}], "url": url, "description": op.get("description", "")}
        body = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {})
        ref = body.get("$ref", "").split("/")[-1]
        if ref:
            ex = spec["components"]["schemas"].get(ref, {}).get("example")
            req["body"] = {"mode": "raw", "raw": json.dumps(ex or {}, indent=2)}
        folders.setdefault((op.get("tags") or ["General"])[0], []).append({"name": op.get("summary", f"{method.upper()} {path}"), "request": req})
coll = {
    "info": {"name": "RouteSphere API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json", "description": "Generated from api/openapi.yaml. Login first (Auth > Log in), then set accessToken and orgId."},
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{accessToken}}", "type": "string"}]},
    "variable": [{"key": "baseUrl", "value": "http://localhost:4000"}, {"key": "orgId", "value": ""}, {"key": "accessToken", "value": ""}, {"key": "id", "value": ""}, {"key": "vehicleId", "value": ""}],
    "item": [{"name": k, "item": v} for k, v in folders.items()],
}
(ROOT / "docs").mkdir(exist_ok=True)
(ROOT / "docs" / "RouteSphere.postman_collection.json").write_text(json.dumps(coll, indent=2))
print(sum(len(v) for v in folders.values()), "requests")
