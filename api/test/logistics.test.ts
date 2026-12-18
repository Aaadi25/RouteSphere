// RouteSphere domain + CAPSTONE tests (A02, A03, A04, A07, A08, A12).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { detectDelays } from '../src/modules/logistics/dispatch.service';
import { __resetProviderLimits, __setProviderFailure } from '../src/integrations/logistics';
import { addMember, api, auth, resetDb, signup } from './helpers';
import { deliverNotification } from '../src/queue/processors';

beforeAll(resetDb); afterAll(async () => { await pool.end(); });
const P = (o: string, rest: string) => `/api/v1/orgs/${o}/${rest}`;
let n = 0;
const iso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

/** owner + warehouse + vehicle + driver(member+record) + customer + dispatcher */
export async function world(capacityKg = 500) {
  const o = await signup(`Logi ${n++}`);
  const wh = (await api().post(P(o.orgId, 'fleet/warehouses')).set(auth(o.token)).send({ code: `WH${n}`, name: 'Pune Hub', address: 'Hinjewadi Phase 1, Pune', lat: 18.59, lng: 73.73 })).body.data;
  const veh = (await api().post(P(o.orgId, 'fleet/vehicles')).set(auth(o.token)).send({ plate: `MH12-${n}`, kind: 'van', capacityKg, homeWarehouseId: wh.id })).body.data;
  const drvUser = await addMember(o.orgId, 'driver');
  const drv = (await api().post(P(o.orgId, 'fleet/drivers')).set(auth(o.token)).send({ userId: drvUser.userId, name: 'Ravi Driver', licenseNo: 'MH-DL-001', vehicleId: veh.id })).body.data;
  const cust = await addMember(o.orgId, 'customer');
  const disp = await addMember(o.orgId, 'dispatcher');
  return { o, wh, veh, drvUser, drv, cust, disp };
}
async function ship(w: Awaited<ReturnType<typeof world>>, extra: object = {}) {
  const r = await api().post(P(w.o.orgId, 'shipments')).set(auth(w.disp.token)).send({ reference: `RS-${Date.now().toString(36).toUpperCase()}-${n++}`, originWarehouseId: w.wh.id, customerId: w.cust.userId, destAddress: 'Koregaon Park, Pune', destLat: 18.536, destLng: 73.893, weightKg: 100, ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data;
}
const assign = (w: any, s: any, version = s.version) => api().post(P(w.o.orgId, `shipments/${s.id}/assign`)).set(auth(w.disp.token)).send({ version, driverId: w.drv.id, vehicleId: w.veh.id });
const status = (w: any, token: string, id: string, st: string, eventId: string, occurredAt?: string) => api().post(P(w.o.orgId, `shipments/${id}/status`)).set(auth(token)).send({ status: st, eventId, ...(occurredAt ? { occurredAt } : {}) });
const gps = (w: any, token: string, events: object[]) => api().post(P(w.o.orgId, 'tracking/gps')).set(auth(token)).send({ events });
const pt = (w: any, eventId: string, minAgo: number, lat = 18.55, lng = 73.8) => ({ eventId, vehicleId: w.veh.id, lat, lng, recordedAt: iso(-minAgo) });

describe('shipments API (A02/A03)', () => {
  it('creates with validation, geocodes via mock when no coords, rejects duplicates and bad input', async () => {
    const w = await world();
    const s = await ship(w); expect(s.status).toBe('created');
    const g = await api().post(P(w.o.orgId, 'shipments')).set(auth(w.o.token)).send({ reference: 'RS-GEO-1', originWarehouseId: w.wh.id, destAddress: 'Baner Road, Pune', weightKg: 5 });
    expect(g.status).toBe(201); expect(g.body.data.dest_lat).toBeGreaterThan(18);
    expect((await api().post(P(w.o.orgId, 'shipments')).set(auth(w.o.token)).send({ reference: s.reference, originWarehouseId: w.wh.id, destAddress: 'X Road', destLat: 1, destLng: 1, weightKg: 1 })).status).toBe(409);
    const bad = await api().post(P(w.o.orgId, 'shipments')).set(auth(w.o.token)).send({ reference: 'bad ref', originWarehouseId: w.wh.id, destAddress: 'x', weightKg: -1 });
    expect(bad.status).toBe(400); expect(bad.body.error.code).toBe('VALIDATION_ERROR'); expect(JSON.stringify(bad.body)).not.toMatch(/stack|at Object/);
    const win = await api().post(P(w.o.orgId, 'shipments')).set(auth(w.o.token)).send({ reference: 'RS-WIN-1', originWarehouseId: w.wh.id, destAddress: 'Aundh', destLat: 18.5, destLng: 73.8, weightKg: 1, windowStart: iso(60), windowEnd: iso(30) });
    expect(win.status).toBe(400);
  });
  it('full lifecycle with proof of delivery; history keeps every event', async () => {
    const w = await world(); const s = await ship(w);
    expect((await assign(w, s)).status).toBe(200);
    for (const [st, id] of [['picked_up', 'e1'], ['in_transit', 'e2'], ['out_for_delivery', 'e3']]) expect((await status(w, w.drvUser.token, s.id, st!, id!)).status).toBe(201);
    expect((await status(w, w.drvUser.token, s.id, 'delivered', 'e4')).body.error.code).toBe('POD_REQUIRED');
    const pod = await api().post(P(w.o.orgId, `shipments/${s.id}/proof`)).set(auth(w.drvUser.token)).send({ recipientName: 'A. Customer', signatureSha256: 'a'.repeat(64) });
    expect(pod.status).toBe(201); expect(pod.body.data.status).toBe('delivered');
    expect((await api().post(P(w.o.orgId, `shipments/${s.id}/proof`)).set(auth(w.drvUser.token)).send({ recipientName: 'A. Customer' })).body.meta.replayed).toBe(true); // retry-safe
    const h = (await api().get(P(w.o.orgId, `shipments/${s.id}/events`)).set(auth(w.o.token))).body.data;
    expect(h.map((e: any) => e.to_status)).toEqual(['created', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered']);
    const notes = (await pool.query(`SELECT type FROM notifications WHERE user_id=$1`, [w.cust.userId])).rows.map((r) => r.type);
    expect(notes).toContain('shipment.delivered');
  });
});

describe('status state machine + idempotent events (A07/A12)', () => {
  it('rejects illegal transitions in code AND in the database', async () => {
    const w = await world(); const s = await ship(w);
    expect((await status(w, w.o.token, s.id, 'in_transit', 'x1')).status).toBe(422);         // created -> in_transit
    await expect(pool.query(`UPDATE shipments SET status='delivered' WHERE id=$1`, [s.id])).rejects.toThrow(/invalid shipment status transition/);
  });
  it('duplicate event ids are no-ops; late (out-of-order) status events are stored but never regress status', async () => {
    const w = await world(); const s = await ship(w); await assign(w, s);
    expect((await status(w, w.drvUser.token, s.id, 'picked_up', 'p1', iso(1))).status).toBe(201);
    const dup = await status(w, w.drvUser.token, s.id, 'picked_up', 'p1', iso(1));
    expect(dup.status).toBe(200); expect(dup.body.meta.duplicate).toBe(true);
    expect((await status(w, w.drvUser.token, s.id, 'in_transit', 't1', iso(3))).status).toBe(201);
    // a delayed "in_transit"-era event that is OLDER than the last applied one arrives now
    const late = await status(w, w.drvUser.token, s.id, 'out_for_delivery', 'late1', iso(2));
    expect(late.status).toBe(202); expect(late.body.meta.applied).toBe(false); expect(late.body.meta.reason).toMatch(/stale/);
    const cur = (await api().get(P(w.o.orgId, `shipments/${s.id}`)).set(auth(w.o.token))).body.data;
    expect(cur.status).toBe('in_transit');
    const rows = (await pool.query('SELECT event_id, applied FROM shipment_events WHERE shipment_id=$1 ORDER BY id', [s.id])).rows;
    expect(rows.filter((r) => r.event_id === 'p1')).toHaveLength(1); expect(rows.find((r) => r.event_id === 'late1')!.applied).toBe(false);
    expect((await status(w, w.drvUser.token, s.id, 'in_transit', 'fut', iso(60))).status).toBe(422); // future timestamp
  });
  it('role rules: customer cannot change status; warehouse cannot cancel', async () => {
    const w = await world(); const s = await ship(w); const wh = await addMember(w.o.orgId, 'warehouse_operator');
    expect((await status(w, w.cust.token, s.id, 'cancelled', 'c1')).status).toBe(403);
    expect((await status(w, wh.token, s.id, 'cancelled', 'c2')).status).toBe(403);
  });
});

describe('dispatch: concurrent assignment + capacity (A07/A12)', () => {
  it('two dispatchers assigning the same shipment at once: exactly one wins, the other gets 409', async () => {
    const w = await world(); const s = await ship(w);
    const d2 = await addMember(w.o.orgId, 'dispatcher');
    const [a, b] = await Promise.all([assign(w, s), api().post(P(w.o.orgId, `shipments/${s.id}/assign`)).set(auth(d2.token)).send({ version: s.version, driverId: w.drv.id, vehicleId: w.veh.id })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const ev = (await pool.query(`SELECT count(*)::int n FROM shipment_events WHERE shipment_id=$1 AND to_status='assigned'`, [s.id])).rows[0].n;
    expect(ev).toBe(1);
  });
  it('vehicle capacity is enforced, also under concurrency', async () => {
    const w = await world(250); const s1 = await ship(w, { weightKg: 150 }); const s2 = await ship(w, { weightKg: 150 });
    const [a, b] = await Promise.all([assign(w, s1), assign(w, s2)]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
    expect([a.body, b.body].find((x) => x.error)!.error.code).toBe('CAPACITY_EXCEEDED');
  });
  it('delay detection is idempotent and notifies dispatchers once', async () => {
    const w = await world(); const s = await ship(w, { windowStart: iso(-120), windowEnd: iso(-60) });
    const r1 = await detectDelays(w.o.orgId); const r2 = await detectDelays(w.o.orgId);
    expect(r1.newlyDelayed).toBe(1); expect(r2.newlyDelayed).toBe(0);
    const n1 = (await pool.query(`SELECT count(*)::int n FROM notifications WHERE type='shipment.delayed' AND payload->>'shipmentId'=$1 AND user_id=$2`, [s.id, w.disp.userId])).rows[0].n;
    expect(n1).toBe(1);
    expect((await api().get(P(w.o.orgId, 'shipments?delayed=true')).set(auth(w.o.token))).body.meta.total).toBe(1);
  });
});

describe('CAPSTONE: late, out-of-order and duplicate GPS updates', () => {
  it('keeps full history, ignores duplicates, and the latest position only moves forward in event time', async () => {
    const w = await world();
    const r = await gps(w, w.drvUser.token, [pt(w, 'g3', 1, 18.56, 73.81), pt(w, 'g1', 10, 18.54, 73.79), pt(w, 'g2', 5, 18.55, 73.80)]); // arrives shuffled
    expect(r.status).toBe(202); expect(r.body.data.summary).toEqual({ accepted: 3 });                     // sorted by event time inside a batch
    // a late event from 20 minutes ago arrives after the newer ones
    const late = await gps(w, w.drvUser.token, [pt(w, 'g0', 20, 18.50, 73.70)]);
    expect(late.body.data.results[0]).toMatchObject({ outcome: 'late' });
    // the same event delivered twice (network retry)
    const dup = await gps(w, w.drvUser.token, [pt(w, 'g3', 1, 18.56, 73.81)]);
    expect(dup.body.data.results[0].outcome).toBe('duplicate');
    const pos = (await api().get(P(w.o.orgId, 'tracking/positions')).set(auth(w.o.token))).body.data[0];
    expect(pos).toMatchObject({ lat: 18.56, lng: 73.81 });                                                   // newest event wins, not the last received
    const hist = (await api().get(P(w.o.orgId, `tracking/vehicles/${w.veh.id}/history`)).set(auth(w.o.token))).body.data;
    expect(hist.map((h: any) => h.event_id)).toEqual(['g0', 'g1', 'g2', 'g3']);                              // history preserved, no duplicates
    expect(hist.find((h: any) => h.event_id === 'g0').quality).toBe('late');
  });
  it('concurrent deliveries of the same and of interleaved events still converge to the newest position', async () => {
    const w = await world();
    const evs = Array.from({ length: 12 }, (_, i) => pt(w, `c${i}`, 30 - i, 18.5 + i * 0.001, 73.8));
    await Promise.all([gps(w, w.drvUser.token, evs.slice(0, 6).reverse()), gps(w, w.drvUser.token, evs.slice(6)), gps(w, w.drvUser.token, evs.slice(3, 9)), gps(w, w.o.token, evs)]);
    const count = (await pool.query('SELECT count(*)::int n FROM gps_events WHERE vehicle_id=$1', [w.veh.id])).rows[0].n;
    expect(count).toBe(12);
    const p = (await pool.query('SELECT event_id FROM vehicle_positions WHERE vehicle_id=$1', [w.veh.id])).rows[0];
    expect(p.event_id).toBe('c11');
  });
  it('rejects impossible coordinates and future timestamps; flags impossible jumps as suspect (not projected)', async () => {
    const w = await world();
    const r = await gps(w, w.drvUser.token, [{ ...pt(w, 'bad1', 1), lat: 123 }, { ...pt(w, 'bad2', 1), lat: 0, lng: 0 }, { ...pt(w, 'fut', 0), recordedAt: iso(30) }]);
    expect(r.body.data.results.map((x: any) => x.reason).sort()).toEqual(['future_timestamp', 'impossible_coordinates', 'impossible_coordinates']);
    await gps(w, w.drvUser.token, [pt(w, 'ok1', 10, 18.55, 73.8)]);
    const jump = await gps(w, w.drvUser.token, [pt(w, 'jump', 9, 28.61, 77.2)]);            // Pune -> Delhi in one minute
    expect(jump.body.data.results[0].outcome).toBe('suspect');
    expect((await pool.query('SELECT event_id FROM vehicle_positions WHERE vehicle_id=$1', [w.veh.id])).rows[0].event_id).toBe('ok1');
    expect((await api().post(P(w.o.orgId, 'tracking/gps')).set(auth(w.drvUser.token)).send({ events: [] })).status).toBe(400);
  });
  it('database refuses edits/deletes of GPS history (append-only)', async () => {
    const w = await world(); await gps(w, w.drvUser.token, [pt(w, 'h1', 2)]);
    await expect(pool.query('DELETE FROM gps_events WHERE vehicle_id=$1', [w.veh.id])).rejects.toThrow(/append-only/);
  });
  it('GPS refreshes the ETA of the vehicle\'s moving shipments', async () => {
    const w = await world(); const s = await ship(w); await assign(w, s);
    await status(w, w.drvUser.token, s.id, 'picked_up', 'p');
    await gps(w, w.drvUser.token, [pt(w, 'eta1', 1, 18.55, 73.85)]);
    const cur = (await api().get(P(w.o.orgId, `shipments/${s.id}`)).set(auth(w.o.token))).body.data;
    expect(new Date(cur.eta).getTime()).toBeGreaterThan(Date.now() - 60_000);
    const eta = await api().get(P(w.o.orgId, `shipments/${s.id}/eta`)).set(auth(w.cust.token));
    expect(eta.status).toBe(200); expect(eta.body.data.source).toBe('fallback-straight-line'); // tracking service not running in this test: labelled fallback
  });
});

describe('location and role security (A04)', () => {
  it('driver sees only assigned shipments and may only report their own vehicle', async () => {
    const w = await world(); const mine = await ship(w); await ship(w); await assign(w, mine);
    const list = (await api().get(P(w.o.orgId, 'shipments')).set(auth(w.drvUser.token))).body;
    expect(list.meta.total).toBe(1); expect(list.data[0].id).toBe(mine.id);
    const otherVeh = (await api().post(P(w.o.orgId, 'fleet/vehicles')).set(auth(w.o.token)).send({ plate: `OT-${n++}`, capacityKg: 100 })).body.data;
    expect((await gps(w, w.drvUser.token, [{ ...pt(w, 'x', 1), vehicleId: otherVeh.id }])).status).toBe(403);
    expect((await api().get(P(w.o.orgId, `tracking/vehicles/${w.veh.id}/history`)).set(auth(w.drvUser.token))).status).toBe(403);
  });
  it('customer sees only own shipments, coarse position while moving, never raw history or fleet', async () => {
    const w = await world(); const s = await ship(w); const other = await ship(w, { customerId: undefined });
    await assign(w, s); await status(w, w.drvUser.token, s.id, 'picked_up', 'p');
    await gps(w, w.drvUser.token, [pt(w, 'cp', 1, 18.551234, 73.801234)]);
    expect((await api().get(P(w.o.orgId, 'shipments')).set(auth(w.cust.token))).body.meta.total).toBe(1);
    expect((await api().get(P(w.o.orgId, `shipments/${other.id}`)).set(auth(w.cust.token))).status).toBe(404); // no existence leak
    const tr = (await api().get(P(w.o.orgId, `shipments/${s.id}/tracking`)).set(auth(w.cust.token))).body.data;
    expect(tr.position).toMatchObject({ lat: 18.551, lng: 73.801 });
    expect((await api().get(P(w.o.orgId, 'tracking/positions')).set(auth(w.cust.token))).status).toBe(403);
    expect((await api().get(P(w.o.orgId, `tracking/vehicles/${w.veh.id}/history`)).set(auth(w.cust.token))).status).toBe(403);
    expect((await api().post(P(w.o.orgId, 'shipments')).set(auth(w.cust.token)).send({})).status).toBe(403);
  });
  it('location history reads are audited; other tenants get 404', async () => {
    const w = await world(); const x = await signup('Other tenant');
    await api().get(P(w.o.orgId, `tracking/vehicles/${w.veh.id}/history`)).set(auth(w.disp.token));
    const a = (await pool.query(`SELECT actor_id FROM audit_logs WHERE action='location.history_read' AND resource_id=$1`, [w.veh.id])).rows;
    expect(a[0].actor_id).toBe(w.disp.userId);
    expect((await api().get(P(w.o.orgId, 'shipments')).set(auth(x.token))).status).toBe(404);
    expect((await api().get(P(x.orgId, `tracking/vehicles/${w.veh.id}/history`)).set(auth(x.token))).status).toBe(404);
  });
});

describe('fleet, maintenance and mock integrations (A02/A08)', () => {
  it('maintenance is idempotent by key; vehicle with active shipments cannot go to maintenance', async () => {
    const w = await world(); const s = await ship(w); await assign(w, s);
    const body = { vehicleId: w.veh.id, kind: 'service', description: 'Oil change', dueDate: '2027-01-05', idempotencyKey: 'mnt-key-0001' };
    expect((await api().post(P(w.o.orgId, 'fleet/maintenance')).set(auth(w.o.token)).send(body)).status).toBe(201);
    const again = await api().post(P(w.o.orgId, 'fleet/maintenance')).set(auth(w.o.token)).send(body);
    expect(again.status).toBe(200); expect(again.body.meta.replayed).toBe(true);
    expect((await api().patch(P(w.o.orgId, `fleet/vehicles/${w.veh.id}`)).set(auth(w.o.token)).send({ version: 1, status: 'maintenance' })).body.error.code).toBe('VEHICLE_IN_USE');
    expect((await api().post(P(w.o.orgId, 'fleet/maintenance')).set(auth(w.disp.token)).send(body)).status).toBe(403);
  });
  it('label mock is idempotent; provider outage and rate limit give safe 503s', async () => {
    const w = await world(); const s = await ship(w);
    const l1 = (await api().post(P(w.o.orgId, `shipments/${s.id}/label`)).set(auth(w.o.token))).body.data;
    const l2 = (await api().post(P(w.o.orgId, `shipments/${s.id}/label`)).set(auth(w.o.token))).body.data;
    expect(l1.labelRef).toBe(l2.labelRef); expect(l2.replayed).toBe(true); expect(l1.mock).toBe(true);
    const s2 = await ship(w); __setProviderFailure('label', true);
    const down = await api().post(P(w.o.orgId, `shipments/${s2.id}/label`)).set(auth(w.o.token));
    __setProviderFailure('label', false);
    expect(down.status).toBe(503); expect(down.body.error.code).toBe('PROVIDER_UNAVAILABLE');
    process.env.MOCK_PROVIDER_LIMIT_PER_MIN = '60'; __resetProviderLimits();
    const codes = []; for (let i = 0; i < 62; i++) codes.push((await api().post(P(w.o.orgId, 'shipments')).set(auth(w.o.token)).send({ reference: `RS-RL-${i}`, originWarehouseId: w.wh.id, destAddress: `Street ${i}, Pune`, weightKg: 1 })).status);
    expect(codes).toContain(503); __resetProviderLimits();
  });
  it('route planning returns a safe 503 when the Python route service is down (manual dispatch still works)', async () => {
    const w = await world(); const s = await ship(w);
    const r = await api().post(P(w.o.orgId, 'dispatch/routes')).set(auth(w.disp.token)).send({ vehicleId: w.veh.id, shipmentIds: [s.id], planDate: '2027-01-02' });
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('ROUTE_SERVICE_UNAVAILABLE');
    expect((await assign(w, s)).status).toBe(200);
  });
  it('dispatcher board and warehouse dashboard aggregate per org', async () => {
    const w = await world(); await ship(w);
    const b = (await api().get(P(w.o.orgId, 'dispatch/board')).set(auth(w.disp.token))).body.data;
    expect(b.byStatus[0]).toMatchObject({ status: 'created', n: 1 });
    const d = (await api().get(P(w.o.orgId, `fleet/warehouses/${w.wh.id}/dashboard`)).set(auth(w.o.token))).body.data;
    expect(d.awaitingPickup).toHaveLength(1);
    expect((await api().get(P(w.o.orgId, 'dispatch/board')).set(auth(w.drvUser.token))).status).toBe(403);
  });
  it('notification outage: SMS provider down -> delivery throws (BullMQ retries), nothing marked sent; recovery delivers exactly once', async () => {
    const w = await world(); const s = await ship(w); await assign(w, s);
    const id = (await pool.query(`SELECT id FROM notifications WHERE type='shipment.assigned' AND user_id=$1`, [w.drvUser.userId])).rows[0].id;
    const mailer = { send: async () => {} } as any;
    __setProviderFailure('sms', true);
    await expect(deliverNotification(id, mailer)).rejects.toThrow(/unavailable/);
    expect((await pool.query('SELECT delivered_at, delivery_claimed_at FROM notifications WHERE id=$1', [id])).rows[0]).toMatchObject({ delivered_at: null, delivery_claimed_at: null }); // lease released for retry
    __setProviderFailure('sms', false);
    expect(await deliverNotification(id, mailer)).toBe('sent');
    expect(await deliverNotification(id, mailer)).toBe('skipped');                                                        // retry after success is a no-op
  });
});
