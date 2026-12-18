"""Tracking computations (A06): GPS event validation, trustworthy latest-position projection, ETA and fleet report.

The Express API is the system of record (it persists every event). This module is the pure, separately testable
implementation of the same rules, used by the FastAPI service for batch projection, ETA and reporting.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from .routing import haversine_km

MAX_KMH = 200.0
FUTURE_TOLERANCE = timedelta(minutes=5)


@dataclass(frozen=True)
class GpsEvent:
    event_id: str
    vehicle_id: str
    lat: float
    lng: float
    recorded_at: datetime


def valid_coords(lat: float, lng: float) -> bool:
    return -90 <= lat <= 90 and -180 <= lng <= 180 and not (lat == 0 and lng == 0)


def project(events: list[GpsEvent], now: datetime) -> dict:
    """Process events in ARRIVAL order (as a stream would). Returns per-event outcome and final latest positions."""
    seen: set[tuple[str, str]] = set()
    latest: dict[str, GpsEvent] = {}
    outcomes: list[dict] = []
    for e in events:
        key = (e.vehicle_id, e.event_id)
        if key in seen:
            outcomes.append({"event_id": e.event_id, "outcome": "duplicate"})
            continue
        if not valid_coords(e.lat, e.lng):
            outcomes.append({"event_id": e.event_id, "outcome": "rejected", "reason": "impossible_coordinates"})
            continue
        if e.recorded_at > now + FUTURE_TOLERANCE:
            outcomes.append({"event_id": e.event_id, "outcome": "rejected", "reason": "future_timestamp"})
            continue
        seen.add(key)
        cur = latest.get(e.vehicle_id)
        if cur and e.recorded_at <= cur.recorded_at:
            outcomes.append({"event_id": e.event_id, "outcome": "late"})
            continue
        if cur:
            hours = max((e.recorded_at - cur.recorded_at).total_seconds() / 3600, 1 / 3600)
            if haversine_km((cur.lat, cur.lng), (e.lat, e.lng)) / hours > MAX_KMH:
                outcomes.append({"event_id": e.event_id, "outcome": "suspect"})
                continue
        latest[e.vehicle_id] = e
        outcomes.append({"event_id": e.event_id, "outcome": "accepted"})
    positions = {v: {"lat": e.lat, "lng": e.lng, "recorded_at": e.recorded_at.isoformat(), "event_id": e.event_id} for v, e in latest.items()}
    return {"outcomes": outcomes, "positions": positions}


def eta(position: tuple[float, float], destination: tuple[float, float], position_at: datetime, avg_speed_kmh: float) -> dict:
    if avg_speed_kmh <= 0:
        raise ValueError("avg_speed_kmh must be positive")
    km = haversine_km(position, destination)
    arrive = position_at + timedelta(hours=km / avg_speed_kmh)
    # confidence drops with distance and with stale positions; it is an estimate, not a verified fact
    return {"distance_km": round(km, 2), "eta": arrive.isoformat(), "method": "haversine/avg-speed", "confidence": round(max(0.2, 0.9 - km / 100), 2)}


def fleet_report(vehicles: list[dict], event_counts: list[dict], now: datetime, stale_after_min: int = 15) -> dict:
    counts: dict[str, dict[str, int]] = {}
    for c in event_counts:
        counts.setdefault(c["vehicle_id"], {})[c["quality"]] = int(c["n"])
    rows, stale = [], 0
    for v in vehicles:
        last = datetime.fromisoformat(v["last_seen"]) if v.get("last_seen") else None
        is_stale = last is None or (now - last) > timedelta(minutes=stale_after_min)
        stale += is_stale
        q = counts.get(v["vehicle_id"], {})
        total = sum(q.values())
        rows.append({"vehicle_id": v["vehicle_id"], "plate": v.get("plate"), "status": v.get("status"), "last_seen": v.get("last_seen"), "stale": is_stale,
                     "events_24h": total, "late_ratio": round(q.get("late", 0) / total, 3) if total else 0.0, "suspect": q.get("suspect", 0)})
    return {"generated_at": now.isoformat(), "vehicles": rows, "summary": {"vehicles": len(rows), "stale": stale, "reporting": len(rows) - stale}}
