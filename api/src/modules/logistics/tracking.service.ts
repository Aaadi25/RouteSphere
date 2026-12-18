// CAPSTONE: GPS updates may arrive late, out of order, or more than once.
// Rules: (1) every distinct event is kept forever in gps_events (append-only);  (2) duplicates (same vehicle+eventId) are a no-op;
// (3) the latest-position projection only moves FORWARD in device time (late events are stored as 'late', never projected);
// (4) physically impossible jumps (> MAX_KMH between consecutive points) are stored as 'suspect' and not projected;
// (5) impossible coordinates / future timestamps are rejected with a reason. All of it per vehicle under a row lock.
import { z } from 'zod';
import { pool, tx } from '../../db/pool';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { gpsEvents, gpsLagSeconds } from '../../lib/metrics';
import { publishOrgEvent } from '../../realtime/bus';
import { audit, driverIdFor, isUuid, uuid, type Actor } from './common';

export const MAX_KMH = 200;
export const FUTURE_TOLERANCE_MS = 5 * 60_000;
export const AVG_SPEED_KMH = 35;
export const gpsEventSchema = z.object({
  eventId: z.string().min(1).max(80), vehicleId: uuid, shipmentId: uuid.optional(),
  lat: z.number(), lng: z.number(),                       // range checked below so a bad point is REJECTED with a reason, not a 400 for the batch
  speedKmh: z.number().min(0).max(300).optional(), recordedAt: z.string().datetime({ offset: true }),
}).strict();
export const ingestSchema = z.object({ events: z.array(gpsEventSchema).min(1).max(500) }).strict();
type Ev = z.infer<typeof gpsEventSchema>;
export type Outcome = 'accepted' | 'duplicate' | 'late' | 'suspect' | 'rejected';

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function validCoords(lat: number, lng: number) { return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0); }

async function ingestOne(a: Actor, e: Ev, allowedVehicle: string | null): Promise<{ eventId: string; outcome: Outcome; reason?: string }> {
  if (!validCoords(e.lat, e.lng)) { gpsEvents.inc({ outcome: 'rejected' }); return { eventId: e.eventId, outcome: 'rejected', reason: 'impossible_coordinates' }; }
  const t = new Date(e.recordedAt);
  if (t.getTime() > Date.now() + FUTURE_TOLERANCE_MS) { gpsEvents.inc({ outcome: 'rejected' }); return { eventId: e.eventId, outcome: 'rejected', reason: 'future_timestamp' }; }
  if (allowedVehicle !== null && e.vehicleId !== allowedVehicle) throw forbidden('Drivers may only report their own vehicle');
  return tx(async (c) => {
    const v = (await c.query('SELECT id FROM vehicles WHERE org_id=$1 AND id=$2 FOR UPDATE', [a.orgId, e.vehicleId])).rows[0];   // serialise per vehicle
    if (!v) throw new AppError(422, 'INVALID_REFERENCE', 'Vehicle not found');
    if ((await c.query('SELECT 1 FROM gps_events WHERE org_id=$1 AND vehicle_id=$2 AND event_id=$3', [a.orgId, e.vehicleId, e.eventId])).rowCount) { gpsEvents.inc({ outcome: 'duplicate' }); return { eventId: e.eventId, outcome: 'duplicate' as Outcome }; }
    const cur = (await c.query('SELECT lat, lng, recorded_at FROM vehicle_positions WHERE org_id=$1 AND vehicle_id=$2', [a.orgId, e.vehicleId])).rows[0];
    let quality: 'ok' | 'late' | 'suspect' = 'ok'; let reason: string | undefined;
    if (cur && t <= new Date(cur.recorded_at)) { quality = 'late'; reason = 'older_than_latest_position'; }
    else if (cur) {
      const hours = (t.getTime() - new Date(cur.recorded_at).getTime()) / 3_600_000;
      const kmh = haversineKm(cur, e) / Math.max(hours, 1 / 3600);
      if (kmh > MAX_KMH) { quality = 'suspect'; reason = `implied_speed_${Math.round(kmh)}_kmh`; }
    }
    const ins = await c.query(`INSERT INTO gps_events(org_id,vehicle_id,shipment_id,event_id,lat,lng,speed_kmh,recorded_at,quality) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
      [a.orgId, e.vehicleId, e.shipmentId ?? null, e.eventId, e.lat, e.lng, e.speedKmh ?? null, t, quality]);
    if (!ins.rowCount) { gpsEvents.inc({ outcome: 'duplicate' }); return { eventId: e.eventId, outcome: 'duplicate' as Outcome }; }
    gpsLagSeconds.observe(Math.max(0, (Date.now() - t.getTime()) / 1000));
    if (quality === 'ok') {
      // Forward-only projection (also safe without the lock: the WHERE makes an older write a no-op)
      await c.query(`INSERT INTO vehicle_positions(org_id,vehicle_id,lat,lng,speed_kmh,recorded_at,event_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (org_id,vehicle_id) DO UPDATE SET lat=EXCLUDED.lat, lng=EXCLUDED.lng, speed_kmh=EXCLUDED.speed_kmh, recorded_at=EXCLUDED.recorded_at, event_id=EXCLUDED.event_id, updated_at=now()
        WHERE vehicle_positions.recorded_at < EXCLUDED.recorded_at`, [a.orgId, e.vehicleId, e.lat, e.lng, e.speedKmh ?? null, t, e.eventId]);
      // refresh ETA of the vehicle's moving shipments (straight-line / average speed: documented approximation)
      const moving = (await c.query(`SELECT id, dest_lat, dest_lng FROM shipments WHERE org_id=$1 AND vehicle_id=$2 AND status IN ('picked_up','in_transit','out_for_delivery')`, [a.orgId, e.vehicleId])).rows;
      for (const s of moving) await c.query('UPDATE shipments SET eta=$3 WHERE org_id=$1 AND id=$2', [a.orgId, s.id, new Date(t.getTime() + (haversineKm(e, { lat: s.dest_lat, lng: s.dest_lng }) / AVG_SPEED_KMH) * 3_600_000)]);
    }
    const outcome: Outcome = quality === 'ok' ? 'accepted' : quality;
    gpsEvents.inc({ outcome });
    return { eventId: e.eventId, outcome, reason };
  });
}

export const trackingService = {
  async ingest(a: Actor, events: Ev[]) {
    const own = a.role === 'driver' ? (await pool.query('SELECT vehicle_id FROM drivers WHERE org_id=$1 AND user_id=$2 AND active', [a.orgId, a.userId])).rows[0]?.vehicle_id ?? '' : null;
    // device events are applied in event-time order inside a batch; order across batches is handled by the forward-only rule
    const sorted = [...events].sort((x, y) => x.recordedAt.localeCompare(y.recordedAt));
    const results = []; for (const e of sorted) results.push(await ingestOne(a, e, own));
    const summary = results.reduce<Record<string, number>>((m, r) => ({ ...m, [r.outcome]: (m[r.outcome] ?? 0) + 1 }), {});
    if (summary.accepted) void publishOrgEvent(a.orgId, { type: 'positions.updated', count: summary.accepted });
    return { results, summary };
  },

  /** Latest positions. Drivers: own vehicle only. Customers use /shipments/:id/tracking instead. */
  async latest(a: Actor) {
    const params: unknown[] = [a.orgId]; let extra = '';
    if (a.role === 'driver') { params.push(a.userId); extra = ' AND v.id = (SELECT vehicle_id FROM drivers WHERE org_id=$1 AND user_id=$2)'; }
    return (await pool.query(`SELECT p.vehicle_id, v.plate, p.lat, p.lng, p.speed_kmh, p.recorded_at, p.updated_at, extract(epoch FROM now()-p.recorded_at)::int AS age_s
      FROM vehicle_positions p JOIN vehicles v ON v.org_id=p.org_id AND v.id=p.vehicle_id WHERE p.org_id=$1${extra} ORDER BY v.plate`, params)).rows;
  },

  /** Sensitive raw location history: needs location:history, bounded window, and every read is audited. */
  async history(a: Actor, vehicleId: string, q: { from?: string; to?: string; limit: number }) {
    if (!isUuid(vehicleId)) throw notFound('Vehicle');
    if (!(await pool.query('SELECT 1 FROM vehicles WHERE org_id=$1 AND id=$2', [a.orgId, vehicleId])).rowCount) throw notFound('Vehicle');
    const to = q.to ? new Date(q.to) : new Date(); const from = q.from ? new Date(q.from) : new Date(to.getTime() - 24 * 3_600_000);
    if (to.getTime() - from.getTime() > 7 * 86_400_000) throw new AppError(400, 'VALIDATION_ERROR', 'History window may not exceed 7 days');
    const rows = (await pool.query(`SELECT event_id, lat, lng, speed_kmh, recorded_at, received_at, quality FROM gps_events WHERE org_id=$1 AND vehicle_id=$2 AND recorded_at BETWEEN $3 AND $4 ORDER BY recorded_at, id LIMIT $5`, [a.orgId, vehicleId, from, to, q.limit])).rows;
    await audit(pool, a, 'location.history_read', 'vehicle', vehicleId, { from, to, rows: rows.length });
    return rows;
  },

  /** Customer/driver/dispatcher view of ONE shipment: latest position only while it is moving; never the history. */
  async shipmentTracking(a: Actor, s: any) {
    const moving = ['picked_up', 'in_transit', 'out_for_delivery'].includes(s.status);
    const pos = moving && s.vehicle_id ? (await pool.query('SELECT lat, lng, recorded_at FROM vehicle_positions WHERE org_id=$1 AND vehicle_id=$2', [a.orgId, s.vehicle_id])).rows[0] ?? null : null;
    const lat = pos && a.role === 'customer' ? Math.round(pos.lat * 1000) / 1000 : pos?.lat; // customers get ~100 m precision
    const lng = pos && a.role === 'customer' ? Math.round(pos.lng * 1000) / 1000 : pos?.lng;
    return { shipmentId: s.id, reference: s.reference, status: s.status, eta: s.eta, isDelayed: s.is_delayed, position: pos ? { lat, lng, recordedAt: pos.recorded_at } : null };
  },
  driverIdFor,
};
