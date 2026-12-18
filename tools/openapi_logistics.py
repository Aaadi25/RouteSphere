"""Adds/refreshes the RouteSphere logistics paths in api/openapi.yaml (run: python tools/openapi_logistics.py)."""
import sys
from pathlib import Path

import yaml

P = Path(__file__).resolve().parent.parent / "api" / "openapi.yaml"
d = yaml.safe_load(P.read_text())
d["info"]["title"] = "RouteSphere API"
d["info"]["description"] = ("RouteSphere: fleet, shipment, dispatch and real-time delivery tracking API (multi-tenant). All business routes live under "
    "`/api/v1/orgs/{orgId}`. Responses: `{data, meta?}`; errors: `{error:{code,message,details?,requestId}}`. Every response carries `x-request-id`. "
    "Pagination: `?page&limit` (max 100). Versioning: URL prefix `/api/v1`. Idempotency: status events use `eventId`, GPS events use `eventId` per vehicle, "
    "maintenance accepts `idempotencyKey`, labels and proof-of-delivery are idempotent per shipment. Rate limits: auth and AI endpoints are rate limited (429).")
S = d["components"]["schemas"]
uuid = {"type": "string", "format": "uuid"}
dt = {"type": "string", "format": "date-time"}
S["ShipmentStatus"] = {"type": "string", "enum": ["created", "assigned", "picked_up", "in_transit", "out_for_delivery", "delivered", "failed", "returned", "cancelled"],
                       "description": "State machine: created->assigned|cancelled; assigned->created|picked_up|cancelled; picked_up->in_transit; in_transit->out_for_delivery|failed; out_for_delivery->delivered(POD only)|failed; failed->out_for_delivery|returned. Enforced in code AND by a DB trigger."}
S["Shipment"] = {"type": "object", "properties": {"id": uuid, "reference": {"type": "string"}, "status": {"$ref": "#/components/schemas/ShipmentStatus"}, "dest_address": {"type": "string"},
                 "dest_lat": {"type": "number"}, "dest_lng": {"type": "number"}, "weight_kg": {"type": "string"}, "window_start": dt, "window_end": dt, "eta": dt, "is_delayed": {"type": "boolean"},
                 "driver_id": uuid, "vehicle_id": uuid, "customer_id": uuid, "version": {"type": "integer"}}}
S["ShipmentCreate"] = {"type": "object", "required": ["reference", "originWarehouseId", "destAddress", "weightKg"], "additionalProperties": False, "properties": {
    "reference": {"type": "string", "pattern": "^[A-Z0-9-]{3,24}$", "example": "RS-1001"}, "originWarehouseId": uuid, "customerId": uuid, "destAddress": {"type": "string", "example": "Koregaon Park, Pune"},
    "destLat": {"type": "number", "minimum": -90, "maximum": 90}, "destLng": {"type": "number", "minimum": -180, "maximum": 180}, "weightKg": {"type": "number", "exclusiveMinimum": True, "minimum": 0, "maximum": 40000},
    "windowStart": dt, "windowEnd": dt, "notes": {"type": "string", "maxLength": 2000}}}
S["Assign"] = {"type": "object", "required": ["version", "driverId", "vehicleId"], "properties": {"version": {"type": "integer", "description": "Optimistic lock: the version you last read"}, "driverId": uuid, "vehicleId": uuid}}
S["StatusEvent"] = {"type": "object", "required": ["eventId", "status"], "properties": {"eventId": {"type": "string", "maxLength": 80, "description": "Idempotency key: the same eventId is a no-op"}, "status": {"$ref": "#/components/schemas/ShipmentStatus"}, "occurredAt": dt, "reason": {"type": "string"}}}
S["Proof"] = {"type": "object", "required": ["recipientName"], "properties": {"recipientName": {"type": "string"}, "signatureSha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"}, "photoObjectKey": {"type": "string"}, "lat": {"type": "number"}, "lng": {"type": "number"}, "capturedAt": dt}}
S["GpsEvent"] = {"type": "object", "required": ["eventId", "vehicleId", "lat", "lng", "recordedAt"], "properties": {"eventId": {"type": "string"}, "vehicleId": uuid, "shipmentId": uuid, "lat": {"type": "number"}, "lng": {"type": "number"}, "speedKmh": {"type": "number"}, "recordedAt": dt}}
S["GpsBatch"] = {"type": "object", "required": ["events"], "properties": {"events": {"type": "array", "minItems": 1, "maxItems": 500, "items": {"$ref": "#/components/schemas/GpsEvent"}}},
                 "example": {"events": [{"eventId": "dev-1-000123", "vehicleId": "00000000-0000-4000-8000-000000000001", "lat": 18.53, "lng": 73.89, "speedKmh": 28, "recordedAt": "2027-01-02T08:05:00Z"}]}}
S["GpsResult"] = {"type": "object", "properties": {"results": {"type": "array", "items": {"type": "object", "properties": {"eventId": {"type": "string"}, "outcome": {"type": "string", "enum": ["accepted", "duplicate", "late", "suspect", "rejected"]}, "reason": {"type": "string"}}}}, "summary": {"type": "object"}}}
S["Vehicle"] = {"type": "object", "required": ["plate", "capacityKg"], "properties": {"plate": {"type": "string"}, "kind": {"type": "string", "enum": ["bike", "van", "truck"]}, "capacityKg": {"type": "number"}, "homeWarehouseId": uuid}}
S["Warehouse"] = {"type": "object", "required": ["code", "name", "address"], "properties": {"code": {"type": "string"}, "name": {"type": "string"}, "address": {"type": "string"}, "lat": {"type": "number"}, "lng": {"type": "number"}}}
S["Driver"] = {"type": "object", "required": ["userId", "name", "licenseNo"], "properties": {"userId": uuid, "name": {"type": "string"}, "licenseNo": {"type": "string"}, "vehicleId": uuid}}
S["Maintenance"] = {"type": "object", "required": ["vehicleId", "kind", "description", "dueDate"], "properties": {"vehicleId": uuid, "kind": {"type": "string", "enum": ["service", "repair", "inspection", "tyres"]}, "description": {"type": "string"}, "dueDate": {"type": "string", "format": "date"}, "odometerKm": {"type": "integer"}, "idempotencyKey": {"type": "string"}}}
S["RoutePlanRequest"] = {"type": "object", "required": ["vehicleId", "shipmentIds", "planDate"], "properties": {"vehicleId": uuid, "shipmentIds": {"type": "array", "items": uuid, "maxItems": 50}, "planDate": {"type": "string", "format": "date"}, "startAt": dt}}

org = {"name": "orgId", "in": "path", "required": True, "schema": uuid}
idp = {"name": "id", "in": "path", "required": True, "schema": uuid}
E = {"400": {"$ref": "#/components/responses/ValidationError"}, "401": {"$ref": "#/components/responses/Unauthenticated"}, "403": {"$ref": "#/components/responses/Forbidden"}, "404": {"$ref": "#/components/responses/NotFound"}}
def op(tag, summary, ok="200", body=None, params=(), extra=None, desc=None):
    o = {"tags": [tag], "summary": summary, "parameters": [org, *params], "responses": {ok: {"description": "OK"}, **E, **(extra or {})}}
    if desc: o["description"] = desc
    if body: o["requestBody"] = {"required": True, "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{body}"}}}}
    return o
B = "/api/v1/orgs/{orgId}"
pg = [{"$ref": "#/components/parameters/page"}, {"$ref": "#/components/parameters/limit"}]
st = {"name": "status", "in": "query", "schema": {"$ref": "#/components/schemas/ShipmentStatus"}}
dl = {"name": "delayed", "in": "query", "schema": {"type": "string", "enum": ["true", "false"]}}
paths = {
 f"{B}/shipments": {"get": op("Shipments", "List shipments (row-scoped: drivers see assigned, customers see own)", params=[*pg, st, dl]), "post": op("Shipments", "Create shipment (mock geocoder when no coordinates)", "201", "ShipmentCreate", extra={"409": {"description": "DUPLICATE_REFERENCE"}, "503": {"description": "PROVIDER_RATE_LIMITED / PROVIDER_UNAVAILABLE (mock geocoder)"}})},
 f"{B}/shipments/my-tasks": {"get": op("Shipments", "Driver task list (active shipments in deadline order)")},
 f"{B}/shipments/{{id}}": {"get": op("Shipments", "Shipment detail with stops and proof", params=[idp]), "delete": op("Shipments", "Soft-delete (created/cancelled only); AI chunks are tombstoned", "204", params=[idp])},
 f"{B}/shipments/{{id}}/events": {"get": op("Shipments", "Status history: every received event incl. ignored (stale/duplicate)", params=[idp])},
 f"{B}/shipments/{{id}}/assign": {"post": op("Dispatch", "Assign driver + vehicle (optimistic lock, capacity check under row lock)", body="Assign", params=[idp], extra={"409": {"$ref": "#/components/responses/VersionConflict"}, "422": {"description": "CAPACITY_EXCEEDED / VEHICLE_UNAVAILABLE / INVALID_TRANSITION"}})},
 f"{B}/shipments/{{id}}/status": {"post": op("Dispatch", "Status event (idempotent by eventId; late events stored, never regress)", "201", "StatusEvent", [idp], {"200": {"description": "Duplicate eventId: no-op"}, "202": {"description": "Stored but not applied (stale / no-op)"}, "422": {"description": "INVALID_TRANSITION / POD_REQUIRED / FUTURE_EVENT"}})},
 f"{B}/shipments/{{id}}/proof": {"post": op("Dispatch", "Proof of delivery -> delivered (retry-safe, one proof per shipment)", "201", "Proof", [idp])},
 f"{B}/shipments/{{id}}/label": {"post": op("Integrations", "Create shipping label (MOCK carrier, idempotent per shipment)", params=[idp], extra={"503": {"description": "PROVIDER_UNAVAILABLE / PROVIDER_RATE_LIMITED"}})},
 f"{B}/shipments/{{id}}/tracking": {"get": op("Tracking", "Latest position for ONE shipment while moving (customers: ~100 m precision, no history)", params=[idp])},
 f"{B}/shipments/{{id}}/eta": {"get": op("Tracking", "ETA (Python tracking service; labelled straight-line fallback)", params=[idp])},
 f"{B}/tracking/gps": {"post": op("Tracking", "Ingest GPS batch (capstone: duplicates no-op, late kept not projected, impossible jumps suspect)", "202", "GpsBatch", desc="Drivers may only report their own vehicle. Each result: accepted | duplicate | late | suspect | rejected(reason).")},
 f"{B}/tracking/positions": {"get": op("Tracking", "Latest vehicle positions (owner/dispatcher/fleet admin/auditor; driver = own vehicle)")},
 f"{B}/tracking/vehicles/{{vehicleId}}/history": {"get": op("Tracking", "Raw GPS history (location:history permission, max 7-day window, every read audited)", params=[{"name": "vehicleId", "in": "path", "required": True, "schema": uuid}, {"name": "from", "in": "query", "schema": dt}, {"name": "to", "in": "query", "schema": dt}])},
 f"{B}/dispatch/board": {"get": op("Dispatch", "Dispatcher board: counts, delayed list, failed jobs")},
 f"{B}/dispatch/detect-delays": {"post": op("Dispatch", "Run delayed-shipment detection now (idempotent; also scheduled every 5 min in the worker)")},
 f"{B}/dispatch/routes": {"get": op("Routes", "List route plans"), "post": op("Routes", "Plan a route (Python optimizer: capacity + time windows)", "201", "RoutePlanRequest", extra={"503": {"description": "ROUTE_SERVICE_UNAVAILABLE (manual dispatch still works)"}})},
 f"{B}/dispatch/routes/{{id}}": {"get": op("Routes", "Route plan detail", params=[idp])},
 f"{B}/dispatch/fleet-report": {"get": op("Tracking", "Aggregated fleet report (Python service; raw fallback)")},
 f"{B}/fleet/warehouses": {"get": op("Fleet", "List warehouses"), "post": op("Fleet", "Create warehouse", "201", "Warehouse")},
 f"{B}/fleet/warehouses/{{id}}/dashboard": {"get": op("Fleet", "Warehouse dashboard", params=[idp])},
 f"{B}/fleet/vehicles": {"get": op("Fleet", "List vehicles with latest position", params=pg), "post": op("Fleet", "Create vehicle", "201", "Vehicle")},
 f"{B}/fleet/vehicles/{{id}}": {"patch": op("Fleet", "Update vehicle status/capacity (version required)", params=[idp], extra={"409": {"$ref": "#/components/responses/VersionConflict"}})},
 f"{B}/fleet/drivers": {"get": op("Fleet", "List drivers"), "post": op("Fleet", "Register a driver (member with role driver)", "201", "Driver")},
 f"{B}/fleet/maintenance": {"get": op("Fleet", "List maintenance records"), "post": op("Fleet", "Schedule maintenance (idempotencyKey replays return 200)", "201", "Maintenance")},
 f"{B}/fleet/maintenance/{{id}}/complete": {"post": op("Fleet", "Complete maintenance", params=[idp])},
}
for k, v in paths.items():
    d["paths"][k] = v
d.setdefault("tags", [])
for t, desc in [("Shipments", "Shipment orders"), ("Dispatch", "Assignment, status state machine, POD, delays"), ("Tracking", "GPS ingestion (capstone), positions, ETA"), ("Routes", "Route planning via the Python service"), ("Fleet", "Warehouses, vehicles, drivers, maintenance"), ("Integrations", "MOCK geocoder / carrier label / SMS")]:
    if not any(x["name"] == t for x in d["tags"]):
        d["tags"].append({"name": t, "description": desc})
P.write_text(yaml.safe_dump(d, sort_keys=False, width=200, allow_unicode=True))
print("paths:", len(d["paths"]), file=sys.stderr)
