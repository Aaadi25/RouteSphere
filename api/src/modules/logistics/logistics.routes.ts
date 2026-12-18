import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool';
import { AppError } from '../../lib/errors';
import { asyncH, body, query, requirePermission, validate } from '../../middleware/core';
import { actor, isUuid } from './common';
import { detectDelays, planRoute, planSchema, shipmentEta } from './dispatch.service';
import { assignSchema, createShipmentSchema, listShipmentsSchema, podSchema, shipmentsService as s, statusEventSchema } from './shipments.service';
import { ingestSchema, trackingService as t } from './tracking.service';

export const shipmentRoutes = Router({ mergeParams: true });
const sid = (req: any) => String(req.params.id);
shipmentRoutes.get('/', requirePermission('shipment:read'), validate(listShipmentsSchema, 'query'), asyncH(async (req, res) => { res.json(await s.list(actor(req), query(req))); }));
shipmentRoutes.post('/', requirePermission('shipment:write'), validate(createShipmentSchema), asyncH(async (req, res) => { res.status(201).json({ data: await s.create(actor(req), body(req)) }); }));
shipmentRoutes.get('/my-tasks', requirePermission('shipment:read'), asyncH(async (req, res) => { res.json({ data: await s.myTasks(actor(req)) }); }));
shipmentRoutes.get('/:id', requirePermission('shipment:read'), asyncH(async (req, res) => { res.json({ data: await s.get(actor(req), sid(req)) }); }));
shipmentRoutes.delete('/:id', requirePermission('shipment:write'), asyncH(async (req, res) => { await s.remove(actor(req), sid(req)); res.status(204).end(); }));
shipmentRoutes.get('/:id/events', requirePermission('shipment:read'), asyncH(async (req, res) => { res.json({ data: await s.history(actor(req), sid(req)) }); }));
shipmentRoutes.post('/:id/assign', requirePermission('shipment:assign'), validate(assignSchema), asyncH(async (req, res) => { res.json({ data: await s.assign(actor(req), sid(req), body(req)) }); }));
shipmentRoutes.post('/:id/status', requirePermission('shipment:status'), validate(statusEventSchema), asyncH(async (req, res) => {
  const r = await s.statusEvent(actor(req), sid(req), body(req));
  res.status(r.duplicate ? 200 : r.applied ? 201 : 202).json({ data: r.shipment, meta: { applied: r.applied, duplicate: r.duplicate, reason: r.reason } });
}));
shipmentRoutes.post('/:id/proof', validate(podSchema), asyncH(async (req, res) => {
  const r = await s.deliver(actor(req), sid(req), body(req));
  res.status(r.replayed ? 200 : 201).json({ data: r.shipment, meta: { proofId: r.proof.id, replayed: r.replayed } });
}));
shipmentRoutes.post('/:id/label', requirePermission('shipment:write'), asyncH(async (req, res) => { res.json({ data: await s.label(actor(req), sid(req)) }); }));
shipmentRoutes.get('/:id/tracking', requirePermission('shipment:read'), asyncH(async (req, res) => {
  const a = actor(req); const sh = await s.get(a, sid(req)); res.json({ data: await t.shipmentTracking(a, sh) });
}));
shipmentRoutes.get('/:id/eta', requirePermission('shipment:read'), asyncH(async (req, res) => {
  const a = actor(req); const sh = await s.get(a, sid(req)); res.json({ data: await shipmentEta(a.orgId, sh, req.id) });
}));

export const trackingRoutes = Router({ mergeParams: true });
trackingRoutes.post('/gps', requirePermission('tracking:ingest'), validate(ingestSchema), asyncH(async (req, res) => { res.status(202).json({ data: await t.ingest(actor(req), body<z.infer<typeof ingestSchema>>(req).events) }); }));
trackingRoutes.get('/positions', asyncH(async (req, res) => {
  const a = actor(req); if (!['owner', 'dispatcher', 'fleet_admin', 'auditor', 'driver'].includes(a.role)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view fleet positions');
  res.json({ data: await t.latest(a) });
}));
const histQ = z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(), limit: z.coerce.number().int().min(1).max(2000).default(500) });
trackingRoutes.get('/vehicles/:vehicleId/history', requirePermission('location:history'), validate(histQ, 'query'), asyncH(async (req, res) => { res.json({ data: await t.history(actor(req), String(req.params.vehicleId), query(req)) }); }));

export const dispatchRoutes = Router({ mergeParams: true });
dispatchRoutes.post('/detect-delays', requirePermission('shipment:assign'), asyncH(async (req, res) => { res.json({ data: await detectDelays(req.member!.orgId) }); }));
dispatchRoutes.post('/routes', requirePermission('route:plan'), validate(planSchema), asyncH(async (req, res) => { res.status(201).json({ data: await planRoute(actor(req), body(req), req.id) }); }));
dispatchRoutes.get('/routes', requirePermission('fleet:read'), asyncH(async (req, res) => { res.json({ data: (await pool.query('SELECT r.*, v.plate FROM route_plans r JOIN vehicles v ON v.org_id=r.org_id AND v.id=r.vehicle_id WHERE r.org_id=$1 ORDER BY r.created_at DESC LIMIT 50', [req.member!.orgId])).rows }); }));
dispatchRoutes.get('/routes/:id', requirePermission('fleet:read'), asyncH(async (req, res) => {
  const id = String(req.params.id); const r = isUuid(id) ? (await pool.query('SELECT * FROM route_plans WHERE org_id=$1 AND id=$2', [req.member!.orgId, id])).rows[0] : null;
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Route plan not found'); res.json({ data: r });
}));
/** Dispatcher board: counts + delayed list, one query each (no N+1). */
dispatchRoutes.get('/board', requirePermission('shipment:assign'), asyncH(async (req, res) => {
  const o = req.member!.orgId;
  const byStatus = (await pool.query(`SELECT status, count(*)::int n FROM shipments WHERE org_id=$1 AND deleted_at IS NULL GROUP BY status`, [o])).rows;
  const delayed = (await pool.query(`SELECT id, reference, status, window_end, eta FROM shipments WHERE org_id=$1 AND is_delayed AND deleted_at IS NULL ORDER BY window_end LIMIT 20`, [o])).rows;
  const fleet = (await pool.query(`SELECT status, count(*)::int n FROM vehicles WHERE org_id=$1 GROUP BY status`, [o])).rows;
  const failedJobs = (await pool.query(`SELECT count(*)::int n FROM failed_jobs WHERE replayed_at IS NULL`)).rows[0]?.n ?? 0;
  res.json({ data: { byStatus, delayed, fleet, failedJobs } });
}));
dispatchRoutes.get('/fleet-report', requirePermission('fleet:read'), asyncH(async (req, res) => {
  const o = req.member!.orgId;
  const positions = (await pool.query(`SELECT v.id AS vehicle_id, v.plate, v.status, p.lat, p.lng, p.recorded_at FROM vehicles v LEFT JOIN vehicle_positions p ON p.org_id=v.org_id AND p.vehicle_id=v.id WHERE v.org_id=$1`, [o])).rows;
  const events = (await pool.query(`SELECT vehicle_id, quality, count(*)::int n FROM gps_events WHERE org_id=$1 AND received_at > now() - interval '24 hours' GROUP BY vehicle_id, quality`, [o])).rows;
  const payload = { vehicles: positions.map((p) => ({ vehicle_id: p.vehicle_id, plate: p.plate, status: p.status, last_seen: p.recorded_at?.toISOString() ?? null })), event_counts: events };
  try { res.json({ data: await (await import('../analytics/analytics.client')).callAnalytics('/v1/tracking/fleet-report', payload, req.id), meta: { source: 'tracking-service' } }); }
  catch { res.json({ data: { vehicles: payload.vehicles, event_counts: events }, meta: { source: 'fallback-raw', note: 'Tracking service unavailable: raw data shown' } }); }
}));
