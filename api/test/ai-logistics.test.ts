// AI over logistics data: retrieval scope (tenant / role / row / deleted), agent approval + idempotency (A03/A04/A07/A08 AI extensions).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { indexSource, reindexOrg, retrieve } from '../src/modules/ai/indexer';
import { addMember, api, auth, resetDb, signup } from './helpers';

beforeAll(resetDb); afterAll(async () => { await pool.end(); });
const P = (o: string, r: string) => `/api/v1/orgs/${o}/${r}`;
let k = 0;
async function setup() {
  const o = await signup(`AIL ${k++}`);
  const wh = (await api().post(P(o.orgId, 'fleet/warehouses')).set(auth(o.token)).send({ code: `A${k}X`, name: 'Hub', address: 'Pune', lat: 18.5, lng: 73.8 })).body.data;
  const veh = (await api().post(P(o.orgId, 'fleet/vehicles')).set(auth(o.token)).send({ plate: `AI-${k}`, capacityKg: 900 })).body.data;
  const c1 = await addMember(o.orgId, 'customer'); const c2 = await addMember(o.orgId, 'customer'); const drv = await addMember(o.orgId, 'driver'); const disp = await addMember(o.orgId, 'dispatcher');
  const mk = async (ref: string, customerId: string, notes: string) => (await api().post(P(o.orgId, 'shipments')).set(auth(o.token)).send({ reference: ref, originWarehouseId: wh.id, customerId, destAddress: 'Aundh, Pune', destLat: 18.56, destLng: 73.81, weightKg: 5, notes })).body.data;
  const s1 = await mk(`RS-C1-${k}`, c1.userId, 'Zebra crate for customer one, deliver to reception desk');
  const s2 = await mk(`RS-C2-${k}`, c2.userId, 'Zebra crate for customer two, secret gate code 4471');
  await api().post(P(o.orgId, 'fleet/maintenance')).set(auth(o.token)).send({ vehicleId: veh.id, kind: 'repair', description: 'Zebra brake pads replacement', dueDate: '2027-02-01' });
  await reindexOrg(o.orgId);
  return { o, wh, veh, c1, c2, drv, disp, s1, s2 };
}

describe('retrieval respects tenant, role, row scope and deletion', () => {
  it('customer retrieves only own shipment; never maintenance or another customer', async () => {
    const w = await setup();
    const hits = await retrieve(w.o.orgId, 'customer', 'zebra crate gate code', { userId: w.c1.userId, minScore: 0 });
    expect(hits.length).toBeGreaterThan(0); expect(hits.every((h) => h.sourceId === w.s1.id)).toBe(true);
    const r = await api().post(P(w.o.orgId, 'ai/ask')).set(auth(w.c1.token)).send({ question: 'what is the secret gate code for the zebra crate?' });
    expect(JSON.stringify(r.body)).not.toContain('4471');
  });
  it('maintenance records are managers-only (dispatcher yes, driver no); other tenants see nothing', async () => {
    const w = await setup(); const x = await signup('AIL other');
    expect((await retrieve(w.o.orgId, 'dispatcher', 'zebra brake pads', { userId: w.disp.userId })).some((h) => h.sourceType === 'maintenance')).toBe(true);
    expect((await retrieve(w.o.orgId, 'driver', 'zebra brake pads', { userId: w.drv.userId, minScore: 0 })).some((h) => h.sourceType === 'maintenance')).toBe(false);
    expect(await retrieve(x.orgId, 'owner', 'zebra crate brake pads', { minScore: 0 })).toEqual([]);
  });
  it('deleted shipments are excluded immediately and tombstoned on re-index', async () => {
    const w = await setup();
    expect((await api().delete(P(w.o.orgId, `shipments/${w.s2.id}`)).set(auth(w.o.token))).status).toBe(204);
    expect((await retrieve(w.o.orgId, 'owner', 'zebra crate gate code', { minScore: 0 })).some((h) => h.sourceId === w.s2.id)).toBe(false);
    await indexSource(w.o.orgId, 'shipment', w.s2.id);
    expect((await pool.query('SELECT deleted_at FROM ai_chunks WHERE source_id=$1', [w.s2.id])).rows.every((r) => r.deleted_at)).toBe(true);
  });
  it('re-index picks up changed content (status change)', async () => {
    const w = await setup();
    const before = (await pool.query('SELECT content FROM ai_chunks WHERE source_id=$1', [w.s1.id])).rows[0].content;
    await api().post(P(w.o.orgId, `shipments/${w.s1.id}/status`)).set(auth(w.o.token)).send({ status: 'cancelled', eventId: 'cx' });
    await indexSource(w.o.orgId, 'shipment', w.s1.id);
    const after = (await pool.query('SELECT content FROM ai_chunks WHERE source_id=$1', [w.s1.id])).rows[0].content;
    expect(before).toContain('created'); expect(after).toContain('cancelled');
  });
});

describe('logistics agent: human approval, permissions, idempotency', () => {
  it('maintenance proposal waits for approval; double approval creates exactly one record; audit records approver', async () => {
    const w = await setup();
    const run = (await api().post(P(w.o.orgId, 'ai/agent/runs')).set(auth(w.o.token)).send({ goal: `schedule maintenance for vehicle ${w.veh.id}: replace brake light` })).body.data;
    expect(run.status).toBe('awaiting_approval'); expect(run.plan[0].tool).toBe('create_maintenance');
    expect((await pool.query(`SELECT count(*)::int n FROM maintenance_records WHERE vehicle_id=$1 AND description LIKE 'replace brake light%'`, [w.veh.id])).rows[0].n).toBe(0);
    const [a, b] = await Promise.all([api().post(P(w.o.orgId, `ai/agent/runs/${run.id}/approve`)).set(auth(w.o.token)), api().post(P(w.o.orgId, `ai/agent/runs/${run.id}/approve`)).set(auth(w.o.token))]);
    expect([a.status, b.status]).toContain(200);
    expect((await pool.query(`SELECT count(*)::int n FROM maintenance_records WHERE vehicle_id=$1 AND description LIKE 'replace brake light%'`, [w.veh.id])).rows[0].n).toBe(1);
    const aud = (await pool.query(`SELECT actor_id FROM audit_logs WHERE action='ai.agent.approved' AND resource_id=$1`, [run.id])).rows;
    expect(aud[0].actor_id).toBe(w.o.userId);
  });
  it('a dispatcher cannot get a maintenance write planned (per-step permission); driver read tool is row-scoped', async () => {
    const w = await setup();
    const r = (await api().post(P(w.o.orgId, 'ai/agent/runs')).set(auth(w.disp.token)).send({ goal: `schedule maintenance for vehicle ${w.veh.id}: tyres` })).body.data;
    expect(r.status).toBe('escalated'); expect(r.error).toMatch(/may not use create_maintenance/);
    const mcp = await api().post(P(w.o.orgId, 'ai/mcp')).set(auth(w.c1.token)).send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_shipments', arguments: {} } });
    expect(mcp.body.result.content ?? mcp.body.result).toBeTruthy();
    expect(JSON.stringify(mcp.body)).not.toContain(w.s2.reference);
  });
});
