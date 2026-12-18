// Fleet: warehouses, vehicles, drivers, maintenance (A02/A03).
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx, onCommit } from '../../db/pool';
import { AppError, conflict, notFound } from '../../lib/errors';
import { asyncH, body, query, requirePermission, validate } from '../../middleware/core';
import { geocode } from '../../integrations/logistics';
import { scheduleIndex } from '../ai/indexer';
import { actor, audit, isUuid, lat, lng, page, uuid } from './common';

export const fleetRoutes = Router({ mergeParams: true });
const pg = (e: any, what: string) => {
  if (e.code === '23505') return conflict('DUPLICATE', `${what} already exists`);
  if (e.code === '23503') return new AppError(422, 'INVALID_REFERENCE', 'A referenced record does not exist in this organization');
  return e;
};

// ---- warehouses
export const warehouseSchema = z.object({ code: z.string().regex(/^[A-Z0-9-]{2,12}$/), name: z.string().trim().min(1).max(160), address: z.string().trim().min(3).max(300), lat: lat.optional(), lng: lng.optional() }).strict();
fleetRoutes.get('/warehouses', requirePermission('fleet:read'), asyncH(async (req, res) => {
  res.json({ data: (await pool.query('SELECT * FROM warehouses WHERE org_id=$1 ORDER BY code', [req.member!.orgId])).rows });
}));
fleetRoutes.post('/warehouses', requirePermission('warehouse:write'), validate(warehouseSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof warehouseSchema>>(req);
  const pos = v.lat !== undefined && v.lng !== undefined ? { lat: v.lat, lng: v.lng } : geocode(a.orgId, v.address); // MOCK geocoder when coordinates are not supplied
  try {
    const w = await tx(async (c) => {
      const r = (await c.query('INSERT INTO warehouses(org_id,code,name,address,lat,lng) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [a.orgId, v.code, v.name, v.address, pos.lat, pos.lng])).rows[0];
      await audit(c, a, 'warehouse.created', 'warehouse', r.id); return r;
    });
    res.status(201).json({ data: w });
  } catch (e) { throw pg(e, 'Warehouse code'); }
}));
/** Warehouse dashboard: inbound/outbound counts per status for one warehouse. */
fleetRoutes.get('/warehouses/:id/dashboard', requirePermission('fleet:read'), asyncH(async (req, res) => {
  const orgId = req.member!.orgId; const id = String(req.params.id);
  if (!isUuid(id) || !(await pool.query('SELECT 1 FROM warehouses WHERE org_id=$1 AND id=$2', [orgId, id])).rowCount) throw notFound('Warehouse');
  const r = await pool.query(`SELECT status, count(*)::int n, COALESCE(sum(weight_kg),0)::float kg FROM shipments WHERE org_id=$1 AND origin_warehouse_id=$2 AND deleted_at IS NULL GROUP BY status`, [orgId, id]);
  const awaiting = (await pool.query(`SELECT id, reference, status, weight_kg FROM shipments WHERE org_id=$1 AND origin_warehouse_id=$2 AND status IN ('created','assigned') AND deleted_at IS NULL ORDER BY window_start NULLS LAST LIMIT 50`, [orgId, id])).rows;
  res.json({ data: { byStatus: r.rows, awaitingPickup: awaiting } });
}));

// ---- vehicles
export const vehicleSchema = z.object({ plate: z.string().trim().min(2).max(20), kind: z.enum(['bike', 'van', 'truck']).default('van'), capacityKg: z.number().positive().max(40000), homeWarehouseId: uuid.optional() }).strict();
const vehicleUpdate = z.object({ version: z.number().int().min(1), status: z.enum(['active', 'maintenance', 'retired']).optional(), capacityKg: z.number().positive().max(40000).optional() }).strict();
fleetRoutes.get('/vehicles', requirePermission('fleet:read'), validate(page, 'query'), asyncH(async (req, res) => {
  const q = query<z.infer<typeof page>>(req);
  const rows = (await pool.query(`SELECT v.*, d.name AS driver_name, p.lat, p.lng, p.recorded_at AS position_at FROM vehicles v
    LEFT JOIN drivers d ON d.org_id=v.org_id AND d.vehicle_id=v.id LEFT JOIN vehicle_positions p ON p.org_id=v.org_id AND p.vehicle_id=v.id
    WHERE v.org_id=$1 ORDER BY v.plate LIMIT $2 OFFSET $3`, [req.member!.orgId, q.limit, (q.page - 1) * q.limit])).rows;
  const total = (await pool.query('SELECT count(*)::int n FROM vehicles WHERE org_id=$1', [req.member!.orgId])).rows[0].n;
  res.json({ data: rows, meta: { page: q.page, limit: q.limit, total } });
}));
fleetRoutes.post('/vehicles', requirePermission('fleet:write'), validate(vehicleSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof vehicleSchema>>(req);
  try {
    const r = await tx(async (c) => {
      const x = (await c.query('INSERT INTO vehicles(org_id,plate,kind,capacity_kg,home_warehouse_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [a.orgId, v.plate.toUpperCase(), v.kind, v.capacityKg, v.homeWarehouseId ?? null])).rows[0];
      await audit(c, a, 'vehicle.created', 'vehicle', x.id); return x;
    });
    res.status(201).json({ data: r });
  } catch (e) { throw pg(e, 'Vehicle plate'); }
}));
fleetRoutes.patch('/vehicles/:id', requirePermission('fleet:write'), validate(vehicleUpdate), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof vehicleUpdate>>(req); const id = String(req.params.id);
  if (!isUuid(id)) throw notFound('Vehicle');
  const r = await tx(async (c) => {
    const cur = (await c.query('SELECT * FROM vehicles WHERE org_id=$1 AND id=$2 FOR UPDATE', [a.orgId, id])).rows[0];
    if (!cur) throw notFound('Vehicle');
    if (cur.version !== v.version) throw conflict('VERSION_CONFLICT', 'Vehicle was modified by someone else. Reload and retry.', { currentVersion: cur.version });
    if (v.status && v.status !== 'active' && (await c.query(`SELECT 1 FROM shipments WHERE org_id=$1 AND vehicle_id=$2 AND status IN ('assigned','picked_up','in_transit','out_for_delivery')`, [a.orgId, id])).rowCount)
      throw new AppError(422, 'VEHICLE_IN_USE', 'Vehicle has active shipments; reassign them first');
    const x = (await c.query('UPDATE vehicles SET status=COALESCE($3,status), capacity_kg=COALESCE($4,capacity_kg), version=version+1 WHERE org_id=$1 AND id=$2 RETURNING *', [a.orgId, id, v.status ?? null, v.capacityKg ?? null])).rows[0];
    await audit(c, a, 'vehicle.updated', 'vehicle', id, { status: v.status, capacityKg: v.capacityKg }); return x;
  });
  res.json({ data: r });
}));

// ---- drivers (a driver is an org member with role "driver")
export const driverSchema = z.object({ userId: uuid, name: z.string().trim().min(1).max(120), licenseNo: z.string().trim().min(3).max(40), vehicleId: uuid.optional() }).strict();
fleetRoutes.get('/drivers', requirePermission('fleet:read'), asyncH(async (req, res) => {
  res.json({ data: (await pool.query('SELECT d.*, v.plate FROM drivers d LEFT JOIN vehicles v ON v.org_id=d.org_id AND v.id=d.vehicle_id WHERE d.org_id=$1 ORDER BY d.name', [req.member!.orgId])).rows });
}));
fleetRoutes.post('/drivers', requirePermission('fleet:write'), validate(driverSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof driverSchema>>(req);
  const m = (await pool.query('SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2', [a.orgId, v.userId])).rows[0];
  if (!m) throw new AppError(422, 'INVALID_REFERENCE', 'User is not a member of this organization');
  if (m.role !== 'driver') throw new AppError(422, 'NOT_A_DRIVER', 'Only members with the driver role can be registered as drivers');
  try {
    const r = await tx(async (c) => {
      const x = (await c.query('INSERT INTO drivers(org_id,user_id,name,license_no,vehicle_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [a.orgId, v.userId, v.name, v.licenseNo, v.vehicleId ?? null])).rows[0];
      await audit(c, a, 'driver.created', 'driver', x.id); return x;
    });
    res.status(201).json({ data: r });
  } catch (e) { throw pg(e, 'Driver (or vehicle already has a driver)'); }
}));

// ---- maintenance
export const maintenanceSchema = z.object({ vehicleId: uuid, kind: z.enum(['service', 'repair', 'inspection', 'tyres']), description: z.string().trim().min(1).max(2000), dueDate: z.string().date(), odometerKm: z.number().int().min(0).optional(), idempotencyKey: z.string().min(8).max(80).optional() }).strict();
export async function createMaintenance(c: import('pg').PoolClient, a: import('./common').Actor, v: z.infer<typeof maintenanceSchema>) {
  if (v.idempotencyKey) { const prior = (await c.query('SELECT * FROM maintenance_records WHERE org_id=$1 AND idempotency_key=$2', [a.orgId, v.idempotencyKey])).rows[0]; if (prior) return { record: prior, replayed: true }; }
  let r;
  try { r = (await c.query('INSERT INTO maintenance_records(org_id,vehicle_id,kind,description,due_date,odometer_km,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [a.orgId, v.vehicleId, v.kind, v.description, v.dueDate, v.odometerKm ?? null, v.idempotencyKey ?? null, a.userId])).rows[0]; }
  catch (e) { throw pg(e, 'Maintenance record'); }
  await audit(c, a, 'maintenance.created', 'maintenance_record', r.id, { vehicleId: v.vehicleId, kind: v.kind });
  onCommit(c, () => scheduleIndex(a.orgId, 'maintenance', r.id));
  return { record: r, replayed: false };
}
fleetRoutes.get('/maintenance', requirePermission('fleet:read'), asyncH(async (req, res) => {
  const vid = req.query.vehicleId; const params: unknown[] = [req.member!.orgId];
  if (vid !== undefined && !isUuid(vid)) throw new AppError(400, 'VALIDATION_ERROR', 'vehicleId must be a UUID');
  if (vid) params.push(vid);
  res.json({ data: (await pool.query(`SELECT m.*, v.plate FROM maintenance_records m JOIN vehicles v ON v.org_id=m.org_id AND v.id=m.vehicle_id WHERE m.org_id=$1 ${vid ? 'AND m.vehicle_id=$2' : ''} ORDER BY m.due_date LIMIT 200`, params)).rows });
}));
fleetRoutes.post('/maintenance', requirePermission('maintenance:write'), validate(maintenanceSchema), asyncH(async (req, res) => {
  const r = await tx((c) => createMaintenance(c, actor(req), body(req)));
  res.status(r.replayed ? 200 : 201).json({ data: r.record, meta: { replayed: r.replayed } });
}));
fleetRoutes.post('/maintenance/:id/complete', requirePermission('maintenance:write'), validate(z.object({ cost: z.number().min(0).max(1e7).optional() }).strict()), asyncH(async (req, res) => {
  const a = actor(req); const id = String(req.params.id); if (!isUuid(id)) throw notFound('Maintenance record');
  const r = await tx(async (c) => {
    const x = (await c.query(`UPDATE maintenance_records SET status='done', completed_at=now(), cost=$3 WHERE org_id=$1 AND id=$2 AND status='scheduled' RETURNING *`, [a.orgId, id, body<{ cost?: number }>(req).cost ?? null])).rows[0];
    if (!x) { if ((await c.query('SELECT 1 FROM maintenance_records WHERE org_id=$1 AND id=$2', [a.orgId, id])).rowCount) throw conflict('INVALID_STATE', 'Record is not scheduled'); throw notFound('Maintenance record'); }
    await audit(c, a, 'maintenance.completed', 'maintenance_record', id);
    onCommit(c, () => scheduleIndex(a.orgId, 'maintenance', id)); return x;
  });
  res.json({ data: r });
}));
