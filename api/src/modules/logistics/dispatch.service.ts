// Dispatch engine: delayed-shipment detection (idempotent, retry-safe), route planning via the Python optimizer, ETA.
import { z } from 'zod';
import { pool, tx } from '../../db/pool';
import { AppError, notFound } from '../../lib/errors';
import { delayedShipments } from '../../lib/metrics';
import { logger } from '../../lib/logger';
import { callAnalytics } from '../analytics/analytics.client';
import { audit, isUuid, uuid, type Actor } from './common';
import { notifyOnce } from './shipments.service';
import { AVG_SPEED_KMH, haversineKm } from './tracking.service';

/**
 * Marks open shipments as delayed when their delivery window has passed, or their ETA is after window_end.
 * Idempotent: the UPDATE only touches rows not yet flagged, and notifications use a per-shipment dedupe key, so re-runs and
 * worker retries never double-notify. Runs on a schedule in the worker and on demand via POST /dispatch/detect-delays.
 */
export async function detectDelays(orgId?: string, now = new Date()) {
  const r = await pool.query(`UPDATE shipments SET is_delayed=true, updated_at=now()
    WHERE ($1::uuid IS NULL OR org_id=$1) AND deleted_at IS NULL AND NOT is_delayed AND status NOT IN ('delivered','returned','cancelled')
      AND window_end IS NOT NULL AND (window_end < $2 OR (eta IS NOT NULL AND eta > window_end))
    RETURNING id, org_id, reference`, [orgId ?? null, now]);
  for (const s of r.rows) {
    const dispatchers = (await pool.query(`SELECT user_id FROM memberships WHERE org_id=$1 AND role IN ('owner','dispatcher')`, [s.org_id])).rows;
    for (const d of dispatchers) await notifyOnce(pool, { orgId: s.org_id, userId: d.user_id, type: 'shipment.delayed', dedupeKey: `shipment:${s.id}:delayed`, payload: { shipmentId: s.id, title: `Shipment ${s.reference} is delayed` } });
    await pool.query(`INSERT INTO audit_logs(org_id,action,resource_type,resource_id,metadata) VALUES ($1,'shipment.delay_detected','shipment',$2,'{}')`, [s.org_id, s.id]);
  }
  const total = (await pool.query(`SELECT count(*)::int n FROM shipments WHERE ($1::uuid IS NULL OR org_id=$1) AND is_delayed AND deleted_at IS NULL`, [orgId ?? null])).rows[0].n;
  delayedShipments.set(total);
  if (r.rowCount) logger.info({ flagged: r.rowCount }, 'delayed shipments flagged');
  return { newlyDelayed: r.rowCount ?? 0, totalDelayed: total };
}

export const planSchema = z.object({ vehicleId: uuid, shipmentIds: z.array(uuid).min(1).max(50), planDate: z.string().date(), startAt: z.string().datetime({ offset: true }).optional() }).strict();

/** Route planning: Express gathers authorised data, the Python service computes the sequence (it owns the algorithm). */
export async function planRoute(a: Actor, v: z.infer<typeof planSchema>, requestId: string) {
  const veh = (await pool.query(`SELECT v.*, w.lat AS depot_lat, w.lng AS depot_lng FROM vehicles v LEFT JOIN warehouses w ON w.org_id=v.org_id AND w.id=v.home_warehouse_id WHERE v.org_id=$1 AND v.id=$2`, [a.orgId, v.vehicleId])).rows[0];
  if (!veh) throw notFound('Vehicle');
  const ships = (await pool.query(`SELECT s.id, s.reference, s.dest_lat, s.dest_lng, s.weight_kg, s.window_start, s.window_end, w.lat AS o_lat, w.lng AS o_lng FROM shipments s JOIN warehouses w ON w.org_id=s.org_id AND w.id=s.origin_warehouse_id
    WHERE s.org_id=$1 AND s.id = ANY($2) AND s.deleted_at IS NULL AND s.status IN ('created','assigned')`, [a.orgId, v.shipmentIds])).rows;
  if (ships.length !== new Set(v.shipmentIds).size) throw new AppError(422, 'INVALID_REFERENCE', 'Every shipment must exist, be visible to you and be in status created/assigned');
  const depot = veh.depot_lat != null ? { lat: veh.depot_lat, lng: veh.depot_lng } : { lat: ships[0].o_lat, lng: ships[0].o_lng };
  const payload = {
    depot, start_at: v.startAt ?? `${v.planDate}T08:00:00Z`, vehicle_capacity_kg: Number(veh.capacity_kg), avg_speed_kmh: AVG_SPEED_KMH, service_min: 5,
    stops: ships.map((s) => ({ id: s.id, lat: s.dest_lat, lng: s.dest_lng, demand_kg: Number(s.weight_kg), window_start: s.window_start?.toISOString() ?? null, window_end: s.window_end?.toISOString() ?? null })),
  };
  let result: any;
  try { result = await callAnalytics('/v1/routes/optimize', payload, requestId); }
  catch (e) { throw new AppError(503, 'ROUTE_SERVICE_UNAVAILABLE', 'Route calculation is temporarily unavailable. Shipments can still be assigned manually.', { cause: (e as any)?.code }); }
  return tx(async (c) => {
    const p = (await c.query(`INSERT INTO route_plans(org_id,vehicle_id,plan_date,algorithm,total_km,total_min,stops,unassigned,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [a.orgId, v.vehicleId, v.planDate, result.algorithm, result.total_km, result.total_min, JSON.stringify(result.route), JSON.stringify(result.unassigned), a.userId])).rows[0];
    const routed = (result.route as { id: string; eta: string }[]);
    for (const r of routed) await c.query('UPDATE shipments SET route_plan_id=$3, eta=$4 WHERE org_id=$1 AND id=$2', [a.orgId, r.id, p.id, r.eta]);
    await audit(c, a, 'route.planned', 'route_plan', p.id, { stops: routed.length, unassigned: result.unassigned.length });
    return { ...p, limitations: result.limitations };
  });
}

/** ETA for one shipment: Python service first, local straight-line estimate as a labelled fallback. */
export async function shipmentEta(orgId: string, s: any, requestId: string) {
  const pos = s.vehicle_id ? (await pool.query('SELECT lat, lng, recorded_at FROM vehicle_positions WHERE org_id=$1 AND vehicle_id=$2', [orgId, s.vehicle_id])).rows[0] : null;
  if (!pos) return { shipmentId: s.id, eta: s.eta, source: 'stored', note: 'No live position yet' };
  const body = { position: { lat: pos.lat, lng: pos.lng }, destination: { lat: s.dest_lat, lng: s.dest_lng }, position_at: new Date(pos.recorded_at).toISOString(), avg_speed_kmh: AVG_SPEED_KMH };
  try { const r: any = await callAnalytics('/v1/tracking/eta', body, requestId); return { shipmentId: s.id, ...r, source: 'tracking-service' }; }
  catch {
    const km = haversineKm(pos, { lat: s.dest_lat, lng: s.dest_lng });
    return { shipmentId: s.id, eta: new Date(new Date(pos.recorded_at).getTime() + (km / AVG_SPEED_KMH) * 3_600_000).toISOString(), distance_km: Math.round(km * 100) / 100, source: 'fallback-straight-line' };
  }
}
export { isUuid };
