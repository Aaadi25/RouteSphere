"""Route sequencing for one vehicle (A05). Pure functions, no I/O.

Algorithm: greedy nearest-feasible-neighbour construction followed by 2-opt improvement that only accepts
feasible orders. Constraints: vehicle capacity (sum of demand), hard delivery windows (arrive before window_end;
wait until window_start), travel time = haversine distance / average speed, fixed service time per stop.
Stops that cannot be served feasibly are returned in `unassigned` with a reason (never silently dropped).

Limitations (documented, also returned by the API): straight-line distances (no road network or traffic),
a single vehicle per call, heuristic (not guaranteed optimal; 2-opt is O(n^2) per pass so we cap n at 50),
and one delivery per stop (no pickups-and-deliveries pairing).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta

MAX_STOPS = 50
LIMITATIONS = [
    "Straight-line (haversine) distances; no road network or live traffic.",
    "Single vehicle per request; heuristic (nearest feasible neighbour + 2-opt), not guaranteed optimal.",
    "Hard time windows; late stops are reported as unassigned rather than served late.",
]


@dataclass(frozen=True)
class Stop:
    id: str
    lat: float
    lng: float
    demand_kg: float
    window_start: datetime | None = None
    window_end: datetime | None = None


@dataclass
class Plan:
    route: list[dict] = field(default_factory=list)
    unassigned: list[dict] = field(default_factory=list)
    total_km: float = 0.0
    total_min: float = 0.0
    algorithm: str = "nearest-feasible+2opt"


def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    r = 6371.0
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def _simulate(order: list[Stop], depot: tuple[float, float], start: datetime, speed: float, service_min: float):
    """Returns (feasible, legs, km, minutes). legs = [(stop, arrival, depart)]."""
    t, pos, km, legs = start, depot, 0.0, []
    for s in order:
        d = haversine_km(pos, (s.lat, s.lng))
        km += d
        t = t + timedelta(hours=d / speed)
        if s.window_start and t < s.window_start:
            t = s.window_start
        if s.window_end and t > s.window_end:
            return False, legs, km, (t - start).total_seconds() / 60
        arrival = t
        t = t + timedelta(minutes=service_min)
        legs.append((s, arrival, t))
        pos = (s.lat, s.lng)
    return True, legs, km, (t - start).total_seconds() / 60


def optimize(depot: tuple[float, float], stops: list[Stop], capacity_kg: float, start: datetime,
             speed_kmh: float = 35.0, service_min: float = 5.0) -> Plan:
    if speed_kmh <= 0 or capacity_kg <= 0:
        raise ValueError("speed and capacity must be positive")
    if len(stops) > MAX_STOPS:
        raise ValueError(f"at most {MAX_STOPS} stops per request")
    if len({s.id for s in stops}) != len(stops):
        raise ValueError("duplicate stop ids")
    plan = Plan()
    remaining = sorted(stops, key=lambda s: s.id)  # deterministic tie-breaking
    load = 0.0
    for s in list(remaining):
        if s.demand_kg > capacity_kg:
            plan.unassigned.append({"id": s.id, "reason": "exceeds_vehicle_capacity"})
            remaining.remove(s)
    order: list[Stop] = []
    while remaining:
        best = None
        pos = (order[-1].lat, order[-1].lng) if order else depot
        for s in remaining:
            if load + s.demand_kg > capacity_kg:
                continue
            ok, *_ = _simulate(order + [s], depot, start, speed_kmh, service_min)
            if ok:
                d = haversine_km(pos, (s.lat, s.lng))
                if best is None or d < best[0]:
                    best = (d, s)
        if best is None:
            for s in remaining:
                plan.unassigned.append({"id": s.id, "reason": "capacity_full" if load + s.demand_kg > capacity_kg else "time_window_infeasible"})
            break
        order.append(best[1])
        load += best[1].demand_kg
        remaining.remove(best[1])
    # 2-opt improvement, feasible moves only
    improved = True
    while improved and len(order) > 2:
        improved = False
        _, _, best_km, _ = _simulate(order, depot, start, speed_kmh, service_min)
        for i in range(len(order) - 1):
            for j in range(i + 2, len(order) + 1):
                cand = order[:i] + order[i:j][::-1] + order[j:]
                ok, _, km, _ = _simulate(cand, depot, start, speed_kmh, service_min)
                if ok and km < best_km - 1e-9:
                    order, best_km, improved = cand, km, True
    _, legs, km, minutes = _simulate(order, depot, start, speed_kmh, service_min)
    plan.route = [{"id": s.id, "seq": i + 1, "eta": arr.isoformat(), "depart": dep.isoformat(), "demand_kg": s.demand_kg} for i, (s, arr, dep) in enumerate(legs)]
    plan.total_km = round(km, 2)
    plan.total_min = round(minutes, 1)
    return plan
