"""Route optimiser correctness + performance benchmark. Usage: python benchmark_routes.py [stops] [runs]"""
import random
import sys
import time
from datetime import UTC, datetime, timedelta

from analytics_core import routing

N = int(sys.argv[1]) if len(sys.argv) > 1 else 50
RUNS = int(sys.argv[2]) if len(sys.argv) > 2 else 5
random.seed(42)
start = datetime(2027, 1, 2, 8, 0, tzinfo=UTC)
depot = (18.5089, 73.9260)
gain, times = [], []
for _ in range(RUNS):
    stops = [routing.Stop(f"s{i}", 18.45 + random.random() * 0.2, 73.72 + random.random() * 0.25, random.randint(5, 40),
                          None, start + timedelta(hours=10)) for i in range(N)]
    t0 = time.perf_counter()
    plan = routing.optimize(depot, stops, capacity_kg=10_000, start=start)
    times.append(time.perf_counter() - t0)
    _, _, naive_km, _ = routing._simulate(stops, depot, start, 35, 5)
    assert sum(r["demand_kg"] for r in plan.route) <= 10_000
    assert len(plan.route) + len(plan.unassigned) == N
    gain.append(1 - plan.total_km / naive_km)
print(f"stops={N} runs={RUNS} avg_ms={1000 * sum(times) / RUNS:.1f} max_ms={1000 * max(times):.1f} "
      f"avg_distance_saving_vs_input_order={100 * sum(gain) / RUNS:.1f}%")
