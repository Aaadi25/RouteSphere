// Shipments, assignment (dispatch), status state machine, delivery proof (A02/A03/A04/A07).
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { onCommit, pool, tx, type Db } from '../../db/pool';
import { ACTIVE, canShip, SHIPMENT_STATUSES, STATUS_ROLES, TERMINAL, type ShipmentStatus } from '../../domain/shipmentStatus';
import { can } from '../../domain/rbac';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import { shipmentEvents } from '../../lib/metrics';
import { enqueueNotification } from '../../queue/queues';
import { publishOrgEvent } from '../../realtime/bus';
import { createLabel, geocode } from '../../integrations/logistics';
import { scheduleIndex } from '../ai/indexer';
import { audit, driverIdFor, isUuid, lat, lng, page, shipmentScope, uuid, type Actor } from './common';

const iso = z.string().datetime({ offset: true });
export const createShipmentSchema = z.object({
  reference: z.string().regex(/^[A-Z0-9-]{3,24}$/, 'reference: 3-24 chars A-Z, 0-9, -'),
  originWarehouseId: uuid, customerId: uuid.optional(),
  destAddress: z.string().trim().min(3).max(300), destLat: lat.optional(), destLng: lng.optional(),
  weightKg: z.number().positive().max(40000),
  windowStart: iso.optional(), windowEnd: iso.optional(), notes: z.string().max(2000).optional(),
}).strict().refine((v) => !v.windowStart || !v.windowEnd || v.windowEnd > v.windowStart, { message: 'windowEnd must be after windowStart', path: ['windowEnd'] })
  .refine((v) => (v.destLat === undefined) === (v.destLng === undefined), { message: 'destLat and destLng go together', path: ['destLat'] });
export const listShipmentsSchema = page.extend({ status: z.enum(SHIPMENT_STATUSES).optional(), delayed: z.enum(['true', 'false']).optional(), q: z.string().max(40).optional(), driverId: uuid.optional() });
export const assignSchema = z.object({ version: z.number().int().min(1), driverId: uuid, vehicleId: uuid }).strict();
export const statusEventSchema = z.object({ eventId: z.string().min(1).max(80), status: z.enum(SHIPMENT_STATUSES), occurredAt: iso.optional(), reason: z.string().max(300).optional() }).strict();
export const podSchema = z.object({ recipientName: z.string().trim().min(1).max(120), signatureSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), photoObjectKey: z.string().max(300).optional(), lat: lat.optional(), lng: lng.optional(), capturedAt: iso.optional() }).strict();

async function notifyOnce(db: Db, n: { orgId: string; userId: string; type: string; dedupeKey: string; payload: object }) {
  const r = await db.query(`INSERT INTO notifications(org_id,user_id,type,dedupe_key,payload) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING id`, [n.orgId, n.userId, n.type, n.dedupeKey, JSON.stringify(n.payload)]);
  if (r.rowCount === 1) { const id = r.rows[0].id; onCommit(db, () => enqueueNotification(id)); onCommit(db, () => publishOrgEvent(n.orgId, { type: 'notification.created', userId: n.userId, notificationId: id, notificationType: n.type })); }
}
export { notifyOnce };

async function loadScoped(db: Db, a: Actor, id: string, lock = false) {
  if (!isUuid(id)) throw notFound('Shipment');
  const params: unknown[] = [a.orgId, id]; const scope = await shipmentScope(db, a, params);
  const s = (await db.query(`SELECT s.* FROM shipments s WHERE s.org_id=$1 AND s.id=$2 AND s.deleted_at IS NULL${scope}${lock ? ' FOR UPDATE' : ''}`, params)).rows[0];
  if (!s) throw notFound('Shipment'); // out-of-scope looks exactly like missing (no existence leak)
  return s;
}

export const shipmentsService = {
  async create(a: Actor, v: z.infer<typeof createShipmentSchema>) {
    const pos = v.destLat !== undefined ? { lat: v.destLat, lng: v.destLng! } : geocode(a.orgId, v.destAddress);
    if (v.customerId) {
      const m = (await pool.query('SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2', [a.orgId, v.customerId])).rows[0];
      if (!m || m.role !== 'customer') throw new AppError(422, 'INVALID_CUSTOMER', 'customerId must be a member with the customer role');
    }
    try {
      return await tx(async (c) => {
        const s = (await c.query(`INSERT INTO shipments(org_id,reference,customer_id,origin_warehouse_id,dest_address,dest_lat,dest_lng,weight_kg,window_start,window_end,notes,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [a.orgId, v.reference, v.customerId ?? null, v.originWarehouseId, v.destAddress, pos.lat, pos.lng, v.weightKg, v.windowStart ?? null, v.windowEnd ?? null, v.notes ?? '', a.userId])).rows[0];
        await c.query(`INSERT INTO shipment_stops(org_id,shipment_id,seq,kind,address,lat,lng) SELECT $1,$2,1,'pickup',w.address,w.lat,w.lng FROM warehouses w WHERE w.org_id=$1 AND w.id=$3`, [a.orgId, s.id, v.originWarehouseId]);
        await c.query(`INSERT INTO shipment_stops(org_id,shipment_id,seq,kind,address,lat,lng) VALUES ($1,$2,2,'dropoff',$3,$4,$5)`, [a.orgId, s.id, v.destAddress, pos.lat, pos.lng]);
        await c.query(`INSERT INTO shipment_events(org_id,shipment_id,event_id,from_status,to_status,occurred_at,applied,source,actor_id,request_id) VALUES ($1,$2,'create',NULL,'created',now(),true,'dispatcher',$3,$4)`, [a.orgId, s.id, a.userId, a.requestId ?? null]);
        await audit(c, a, 'shipment.created', 'shipment', s.id, { reference: s.reference });
        onCommit(c, () => publishOrgEvent(a.orgId, { type: 'shipment.created', shipmentId: s.id }));
        onCommit(c, () => scheduleIndex(a.orgId, 'shipment', s.id));
        return s;
      });
    } catch (e: any) {
      if (e.code === '23505') throw conflict('DUPLICATE_REFERENCE', 'A shipment with this reference already exists');
      if (e.code === '23503') throw new AppError(422, 'INVALID_REFERENCE', 'Warehouse or customer not found in this organization');
      throw e;
    }
  },

  async list(a: Actor, q: z.infer<typeof listShipmentsSchema>) {
    const params: unknown[] = [a.orgId]; let where = 's.org_id=$1 AND s.deleted_at IS NULL' + (await shipmentScope(pool, a, params));
    const add = (sql: string, v: unknown) => { params.push(v); where += ` AND ${sql.replace('?', `$${params.length}`)}`; };
    if (q.status) add('s.status=?', q.status);
    if (q.delayed) add('s.is_delayed=?', q.delayed === 'true');
    if (q.driverId) add('s.driver_id=?', q.driverId);
    if (q.q) add(`s.reference ILIKE '%' || ? || '%'`, q.q.replace(/[%_\\]/g, '\\$&'));
    const total = (await pool.query(`SELECT count(*)::int n FROM shipments s WHERE ${where}`, params)).rows[0].n;
    const rows = (await pool.query(`SELECT s.*, d.name AS driver_name, v.plate FROM shipments s LEFT JOIN drivers d ON d.org_id=s.org_id AND d.id=s.driver_id LEFT JOIN vehicles v ON v.org_id=s.org_id AND v.id=s.vehicle_id
      WHERE ${where} ORDER BY s.created_at DESC, s.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, q.limit, (q.page - 1) * q.limit])).rows;
    return { data: rows, meta: { page: q.page, limit: q.limit, total } };
  },

  async get(a: Actor, id: string) {
    const s = await loadScoped(pool, a, id);
    const names = (await pool.query('SELECT d.name AS driver_name, v.plate FROM shipments x LEFT JOIN drivers d ON d.org_id=x.org_id AND d.id=x.driver_id LEFT JOIN vehicles v ON v.org_id=x.org_id AND v.id=x.vehicle_id WHERE x.org_id=$1 AND x.id=$2', [a.orgId, id])).rows[0];
    const stops = (await pool.query('SELECT seq,kind,address,lat,lng,completed_at FROM shipment_stops WHERE org_id=$1 AND shipment_id=$2 ORDER BY seq', [a.orgId, id])).rows;
    const proof = (await pool.query('SELECT recipient_name, captured_at, photo_object_key IS NOT NULL AS has_photo FROM delivery_proofs WHERE org_id=$1 AND shipment_id=$2', [a.orgId, id])).rows[0] ?? null;
    return { ...s, ...names, stops, proof };
  },

  async history(a: Actor, id: string) {
    await loadScoped(pool, a, id);
    return (await pool.query('SELECT event_id, from_status, to_status, occurred_at, received_at, applied, reason, source FROM shipment_events WHERE org_id=$1 AND shipment_id=$2 ORDER BY occurred_at, id', [a.orgId, id])).rows;
  },

  /** Dispatch: assign driver + vehicle. Optimistic version check on the shipment + row lock on the vehicle serialises capacity checks. */
  async assign(a: Actor, id: string, v: z.infer<typeof assignSchema>) {
    return tx(async (c) => {
      const s = await loadScoped(c, a, id, true);
      if (s.version !== v.version) throw conflict('VERSION_CONFLICT', 'Shipment was changed by someone else. Reload and retry.', { currentVersion: s.version });
      if (!['created', 'assigned'].includes(s.status)) throw new AppError(422, 'INVALID_TRANSITION', `Cannot assign a shipment that is ${s.status}`);
      const veh = (await c.query('SELECT * FROM vehicles WHERE org_id=$1 AND id=$2 FOR UPDATE', [a.orgId, v.vehicleId])).rows[0];
      if (!veh) throw new AppError(422, 'INVALID_REFERENCE', 'Vehicle not found');
      if (veh.status !== 'active') throw new AppError(422, 'VEHICLE_UNAVAILABLE', `Vehicle is ${veh.status}`);
      const drv = (await c.query('SELECT * FROM drivers WHERE org_id=$1 AND id=$2 AND active', [a.orgId, v.driverId])).rows[0];
      if (!drv) throw new AppError(422, 'INVALID_REFERENCE', 'Driver not found');
      const load = Number((await c.query(`SELECT COALESCE(sum(weight_kg),0) kg FROM shipments WHERE org_id=$1 AND vehicle_id=$2 AND id<>$3 AND status = ANY($4)`, [a.orgId, v.vehicleId, id, ACTIVE])).rows[0].kg);
      if (load + Number(s.weight_kg) > Number(veh.capacity_kg))
        throw new AppError(422, 'CAPACITY_EXCEEDED', `Vehicle capacity ${veh.capacity_kg} kg would be exceeded (current load ${load} kg + ${s.weight_kg} kg)`, { capacityKg: Number(veh.capacity_kg), currentLoadKg: load });
      const u = (await c.query(`UPDATE shipments SET driver_id=$3, vehicle_id=$4, status='assigned', status_at=CASE WHEN status='assigned' THEN status_at ELSE now() END, version=version+1, updated_at=now()
        WHERE org_id=$1 AND id=$2 AND version=$5 RETURNING *`, [a.orgId, id, v.driverId, v.vehicleId, v.version])).rows[0];
      if (!u) throw conflict('VERSION_CONFLICT', 'Shipment was changed by someone else. Reload and retry.');
      await c.query(`INSERT INTO shipment_events(org_id,shipment_id,event_id,from_status,to_status,occurred_at,applied,source,actor_id,request_id,reason) VALUES ($1,$2,$3,$4,'assigned',now(),true,'dispatcher',$5,$6,$7)`,
        [a.orgId, id, `assign-v${u.version}`, s.status, a.userId, a.requestId ?? null, `driver ${drv.name}, vehicle ${veh.plate}`]);
      await audit(c, a, 'shipment.assigned', 'shipment', id, { driverId: v.driverId, vehicleId: v.vehicleId });
      await notifyOnce(c, { orgId: a.orgId, userId: drv.user_id, type: 'shipment.assigned', dedupeKey: `shipment:${id}:v${u.version}:assigned`, payload: { shipmentId: id, title: `Shipment ${u.reference}` } });
      onCommit(c, () => publishOrgEvent(a.orgId, { type: 'shipment.updated', shipmentId: id, version: u.version }));
      onCommit(c, () => scheduleIndex(a.orgId, 'shipment', id));
      return u;
    });
  },

  /**
   * Status event (driver app / dispatcher / warehouse). Idempotent by eventId; every event is kept in history.
   * An event is APPLIED only if it is a legal transition AND not older than the last applied event (late events never regress status).
   */
  async statusEvent(a: Actor, id: string, v: z.infer<typeof statusEventSchema>, client?: PoolClient, source: 'driver' | 'dispatcher' | 'warehouse' | 'agent' | 'system' = roleSource(a.role)) {
    const run = async (c: PoolClient) => {
      const s = await loadScoped(c, a, id, true);
      const dup = (await c.query('SELECT applied, to_status, reason FROM shipment_events WHERE org_id=$1 AND shipment_id=$2 AND event_id=$3', [a.orgId, id, v.eventId])).rows[0];
      if (dup) { shipmentEvents.inc({ outcome: 'duplicate' }); return { shipment: s, applied: dup.applied, duplicate: true, reason: dup.reason }; }
      if (!STATUS_ROLES[v.status]?.includes(a.role)) throw forbidden(`Your role cannot set status ${v.status}`);
      if (v.status === 'delivered') throw new AppError(422, 'POD_REQUIRED', 'Use the proof-of-delivery endpoint to mark a shipment delivered');
      const occurred = v.occurredAt ? new Date(v.occurredAt) : new Date();
      if (occurred.getTime() > Date.now() + 5 * 60_000) throw new AppError(422, 'FUTURE_EVENT', 'occurredAt is in the future (device clock skew > 5 min)');
      let reason: string | null = null;
      if (occurred < new Date(s.status_at)) reason = 'stale: older than the last applied status';
      else if (s.status === v.status) reason = 'no-op: already in this status';
      else if (!canShip(s.status as ShipmentStatus, v.status)) reason = `invalid transition ${s.status} -> ${v.status}`;
      const applied = reason === null;
      await c.query(`INSERT INTO shipment_events(org_id,shipment_id,event_id,from_status,to_status,occurred_at,applied,reason,source,actor_id,request_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [a.orgId, id, v.eventId, s.status, v.status, occurred, applied, reason ?? v.reason ?? null, source, a.userId, a.requestId ?? null]);
      shipmentEvents.inc({ outcome: applied ? 'applied' : 'rejected' });
      if (!applied) {
        if (reason!.startsWith('invalid')) throw new AppError(422, 'INVALID_TRANSITION', `Cannot move a shipment from ${s.status} to ${v.status}`);
        return { shipment: s, applied: false, duplicate: false, reason };
      }
      const u = (await c.query(`UPDATE shipments SET status=$3::shipment_status, status_at=$4, version=version+1, updated_at=now(), is_delayed = CASE WHEN $3::text IN ('delivered','returned','cancelled') THEN false ELSE is_delayed END
        ${v.status === 'created' ? ', driver_id=NULL, vehicle_id=NULL' : ''} WHERE org_id=$1 AND id=$2 RETURNING *`, [a.orgId, id, v.status, occurred])).rows[0];
      await audit(c, a, 'shipment.status_changed', 'shipment', id, { from: s.status, to: v.status, eventId: v.eventId });
      if (v.status === 'failed' && u.customer_id) await notifyOnce(c, { orgId: a.orgId, userId: u.customer_id, type: 'shipment.failed', dedupeKey: `shipment:${id}:failed:${v.eventId}`, payload: { shipmentId: id, title: `Shipment ${u.reference}` } });
      onCommit(c, () => publishOrgEvent(a.orgId, { type: 'shipment.updated', shipmentId: id, version: u.version }));
      onCommit(c, () => scheduleIndex(a.orgId, 'shipment', id));
      return { shipment: u, applied: true, duplicate: false, reason: null };
    };
    return client ? run(client) : tx(run);
  },

  /** Proof of delivery: only the assigned driver (or owner/dispatcher), only from out_for_delivery. Proof row + delivered status commit together. */
  async deliver(a: Actor, id: string, v: z.infer<typeof podSchema>) {
    if (!can(a.role, 'pod:write') && a.role !== 'dispatcher') throw forbidden();
    return tx(async (c) => {
      const s = await loadScoped(c, a, id, true);
      const existing = (await c.query('SELECT * FROM delivery_proofs WHERE org_id=$1 AND shipment_id=$2', [a.orgId, id])).rows[0];
      if (existing) return { shipment: s, proof: existing, replayed: true };              // retry-safe
      if (s.status !== 'out_for_delivery') throw new AppError(422, 'INVALID_TRANSITION', `Proof of delivery needs status out_for_delivery (is ${s.status})`);
      const at = v.capturedAt ? new Date(v.capturedAt) : new Date();
      const p = (await c.query(`INSERT INTO delivery_proofs(org_id,shipment_id,recipient_name,signature_sha256,photo_object_key,lat,lng,captured_at,captured_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [a.orgId, id, v.recipientName, v.signatureSha256 ?? null, v.photoObjectKey ?? null, v.lat ?? null, v.lng ?? null, at, a.userId])).rows[0];
      const u = (await c.query(`UPDATE shipments SET status='delivered', status_at=GREATEST(status_at,$3), is_delayed=false, version=version+1, updated_at=now() WHERE org_id=$1 AND id=$2 RETURNING *`, [a.orgId, id, at])).rows[0];
      await c.query(`UPDATE shipment_stops SET completed_at=$3 WHERE org_id=$1 AND shipment_id=$2 AND kind='dropoff'`, [a.orgId, id, at]);
      await c.query(`INSERT INTO shipment_events(org_id,shipment_id,event_id,from_status,to_status,occurred_at,applied,source,actor_id,request_id) VALUES ($1,$2,'pod',$3,'delivered',$4,true,$5,$6,$7)`, [a.orgId, id, s.status, at, roleSource(a.role), a.userId, a.requestId ?? null]);
      await audit(c, a, 'shipment.delivered', 'shipment', id, { proofId: p.id });
      if (u.customer_id) await notifyOnce(c, { orgId: a.orgId, userId: u.customer_id, type: 'shipment.delivered', dedupeKey: `shipment:${id}:delivered`, payload: { shipmentId: id, title: `Shipment ${u.reference}` } });
      onCommit(c, () => publishOrgEvent(a.orgId, { type: 'shipment.updated', shipmentId: id, version: u.version }));
      onCommit(c, () => scheduleIndex(a.orgId, 'shipment', id));
      return { shipment: u, proof: p, replayed: false };
    });
  },

  async label(a: Actor, id: string) {
    return tx(async (c) => {
      const s = await loadScoped(c, a, id, true);
      if (TERMINAL.includes(s.status)) throw new AppError(422, 'INVALID_STATE', 'Shipment is closed');
      const l = await createLabel(c, a.orgId, s);
      if (!s.label_ref) await c.query('UPDATE shipments SET label_ref=$3 WHERE org_id=$1 AND id=$2', [a.orgId, id, l.labelRef]);
      await audit(c, a, 'shipment.label', 'shipment', id, { labelRef: l.labelRef, replayed: l.replayed });
      return l;
    });
  },

  async remove(a: Actor, id: string) {
    await tx(async (c) => {
      const s = await loadScoped(c, a, id, true);
      if (!['created', 'cancelled'].includes(s.status)) throw new AppError(422, 'INVALID_STATE', 'Only created or cancelled shipments can be deleted');
      await c.query('UPDATE shipments SET deleted_at=now() WHERE org_id=$1 AND id=$2', [a.orgId, id]);
      await audit(c, a, 'shipment.deleted', 'shipment', id);
      onCommit(c, () => scheduleIndex(a.orgId, 'shipment', id)); // tombstones the AI chunks
    });
  },

  /** Driver task list: my active shipments in route order. */
  async myTasks(a: Actor) {
    const did = await driverIdFor(pool, a.orgId, a.userId);
    if (!did) return [];
    return (await pool.query(`SELECT s.id, s.reference, s.status, s.dest_address, s.dest_lat, s.dest_lng, s.window_start, s.window_end, s.weight_kg, s.eta, s.is_delayed, s.version, s.vehicle_id
      FROM shipments s WHERE s.org_id=$1 AND s.driver_id=$2 AND s.deleted_at IS NULL AND s.status NOT IN ('delivered','returned','cancelled') ORDER BY s.window_end NULLS LAST, s.created_at`, [a.orgId, did])).rows;
  },
};
export const roleSource = (role: string) => (role === 'driver' ? 'driver' : role === 'warehouse_operator' ? 'warehouse' : 'dispatcher') as 'driver' | 'warehouse' | 'dispatcher';
