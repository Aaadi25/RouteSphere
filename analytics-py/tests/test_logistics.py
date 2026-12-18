from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from analytics_core import routing, tracking

TOKEN = "test-token-0123456789abcdef"
H = {"X-Service-Token": TOKEN}
T0 = datetime(2027, 1, 2, 8, 0, tzinfo=UTC)
DEPOT = (18.5089, 73.9260)


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("ANALYTICS_SERVICE_TOKEN", TOKEN)


@pytest.fixture
def client():
    from service.main import app
    return TestClient(app, raise_server_exceptions=False)


def S(i, lat, lng, kg=10, ws=None, we=None):
    return routing.Stop(f"s{i}", lat, lng, kg, ws, we)


# ---------- route optimisation (A05)
def test_route_visits_all_and_beats_naive_order():
    stops = [S(1, 18.60, 73.75), S(2, 18.51, 73.93), S(3, 18.56, 73.79), S(4, 18.52, 73.92), S(5, 18.59, 73.76)]
    plan = routing.optimize(DEPOT, stops, 500, T0)
    assert sorted(r["id"] for r in plan.route) == ["s1", "s2", "s3", "s4", "s5"] and plan.unassigned == []
    _, _, naive_km, _ = routing._simulate(stops, DEPOT, T0, 35, 5)
    assert plan.total_km < naive_km


def test_capacity_and_windows_are_hard_constraints():
    stops = [S(1, 18.52, 73.92, kg=300), S(2, 18.53, 73.91, kg=300), S(3, 18.54, 73.90, kg=900),
             S(4, 18.70, 73.60, we=T0 + timedelta(minutes=5))]
    plan = routing.optimize(DEPOT, stops, 500, T0)
    reasons = {u["id"]: u["reason"] for u in plan.unassigned}
    assert reasons["s3"] == "exceeds_vehicle_capacity" and reasons["s4"] == "time_window_infeasible"
    assert sum(r["demand_kg"] for r in plan.route) <= 500


def test_waits_for_window_start_and_reports_eta():
    ws = T0 + timedelta(hours=2)
    plan = routing.optimize(DEPOT, [S(1, 18.51, 73.93, ws=ws, we=ws + timedelta(hours=1))], 100, T0)
    assert datetime.fromisoformat(plan.route[0]["eta"]) == ws


def test_invalid_inputs_raise():
    with pytest.raises(ValueError):
        routing.optimize(DEPOT, [S(1, 18.5, 73.9), S(1, 18.6, 73.8)], 100, T0)
    with pytest.raises(ValueError):
        routing.optimize(DEPOT, [S(1, 18.5, 73.9)], 0, T0)


def test_optimize_endpoint_auth_validation_and_success(client):
    body = {"depot": {"lat": 18.5, "lng": 73.9}, "start_at": "2027-01-02T08:00:00Z", "vehicle_capacity_kg": 100,
            "stops": [{"id": "a", "lat": 18.52, "lng": 73.85, "demand_kg": 10}, {"id": "b", "lat": 18.55, "lng": 73.80, "demand_kg": 20}]}
    assert client.post("/v1/routes/optimize", json=body).status_code == 401
    r = client.post("/v1/routes/optimize", json=body, headers=H)
    assert r.status_code == 200 and len(r.json()["route"]) == 2 and r.json()["limitations"]
    bad = client.post("/v1/routes/optimize", json={**body, "stops": [{"id": "a", "lat": 123, "lng": 0, "demand_kg": 1}]}, headers=H)
    assert bad.status_code == 422 and "123" not in bad.text
    dup = client.post("/v1/routes/optimize", json={**body, "stops": [body["stops"][0], body["stops"][0]]}, headers=H)
    assert dup.status_code == 422 and dup.json()["error"]["code"] == "INVALID_ROUTE_INPUT"


# ---------- tracking (A06 + capstone rules)
def E(eid, minute, lat=18.55, lng=73.80, v="v1"):
    return tracking.GpsEvent(eid, v, lat, lng, T0 + timedelta(minutes=minute))


def test_projection_handles_out_of_order_duplicates_and_late():
    evs = [E("e2", 10, 18.56), E("e1", 5, 18.55), E("e2", 10, 18.56), E("e3", 15, 18.57), E("e0", 1, 18.50)]
    r = tracking.project(evs, T0 + timedelta(hours=1))
    assert [o["outcome"] for o in r["outcomes"]] == ["accepted", "late", "duplicate", "accepted", "late"]
    assert r["positions"]["v1"]["event_id"] == "e3"


def test_projection_rejects_bad_coordinates_future_and_flags_jumps():
    evs = [E("a", 0), E("b", 1, lat=95), E("c", 1, lat=0, lng=0), E("d", 120), E("e", 2, 28.6, 77.2)]
    r = tracking.project(evs, T0 + timedelta(minutes=10))
    out = {o["event_id"]: o for o in r["outcomes"]}
    assert out["b"]["reason"] == "impossible_coordinates" and out["c"]["reason"] == "impossible_coordinates"
    assert out["d"]["reason"] == "future_timestamp" and out["e"]["outcome"] == "suspect"
    assert r["positions"]["v1"]["event_id"] == "a"


def test_eta_and_fleet_report_endpoints(client):
    r = client.post("/v1/tracking/eta", headers=H, json={"position": {"lat": 18.5, "lng": 73.8}, "destination": {"lat": 18.6, "lng": 73.9}, "position_at": "2027-01-02T08:00:00Z"})
    assert r.status_code == 200 and r.json()["distance_km"] > 10 and r.json()["eta"] > "2027-01-02T08:00"
    rep = client.post("/v1/tracking/fleet-report", headers=H, json={"now": "2027-01-02T09:00:00Z", "vehicles": [
        {"vehicle_id": "v1", "plate": "A", "last_seen": "2027-01-02T08:58:00+00:00"}, {"vehicle_id": "v2", "plate": "B", "last_seen": None}],
        "event_counts": [{"vehicle_id": "v1", "quality": "ok", "n": 8}, {"vehicle_id": "v1", "quality": "late", "n": 2}]})
    assert rep.json()["summary"] == {"vehicles": 2, "stale": 1, "reporting": 1}
    assert rep.json()["vehicles"][0]["late_ratio"] == 0.2
    proj = client.post("/v1/tracking/project", headers=H, json={"now": "2027-01-02T09:00:00Z", "events": [
        {"event_id": "x", "vehicle_id": "v", "lat": 18.5, "lng": 73.8, "recorded_at": "2027-01-02T08:10:00Z"},
        {"event_id": "x", "vehicle_id": "v", "lat": 18.5, "lng": 73.8, "recorded_at": "2027-01-02T08:10:00Z"}]})
    assert [o["outcome"] for o in proj.json()["outcomes"]] == ["accepted", "duplicate"]
    assert client.post("/v1/tracking/eta", headers=H, json={"position": {"lat": 0}}).status_code == 422


def test_knowledge_pipeline_on_versioned_logistics_sample(tmp_path):
    from pathlib import Path

    from analytics_core import knowledge as k
    src = Path(__file__).resolve().parent.parent / "sample_data" / "logistics_knowledge_v1.jsonl"
    r1 = k.run(src, tmp_path / "out.jsonl", tmp_path / "ck.json")
    assert (r1.read, r1.rejected, r1.empty, r1.duplicates, r1.chunks) == (5, 2, 1, 1, 3)
    r2 = k.run(src, tmp_path / "out.jsonl", tmp_path / "ck.json")  # resume: nothing re-done, nothing duplicated
    assert r2.skipped_batches == 1 and len((tmp_path / "out.jsonl").read_text().splitlines()) == 3
    assert "ops@example.test" not in (tmp_path / "out.jsonl").read_text()
