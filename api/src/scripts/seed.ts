export {};
// Synthetic RouteSphere demo data through the REAL API (validation, tenancy, audit all apply).
// Usage: API_URL=http://localhost:4000 npm run seed     (safe to re-run: stops if the demo org already exists)
// Every person, address and vehicle is fictional. *.test addresses never receive mail.
const API = (process.env.API_URL ?? 'http://localhost:4000') + '/api/v1';
const PASSWORD = process.env.SEED_PASSWORD ?? 'Demo-Passw0rd-2026!';
const D = process.env.SEED_DOMAIN ?? 'routesphere.test';

async function call<T = any>(path: string, method: string, token?: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) { const e: any = new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(j.error ?? j)}`); e.status = r.status; throw e; }
  return j.data;
}
const iso = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

async function member(orgId: string, ownerTok: string, name: string, role: string) {
  const email = `${role.replace(/_/g, '.')}@${D}`;
  const inv = await call(`/orgs/${orgId}/invitations`, 'POST', ownerTok, { email, role });
  const s = await call('/auth/signup', 'POST', undefined, { email, password: PASSWORD, name, orgName: `${name} personal` });
  await call('/invitations/accept', 'POST', s.accessToken, { token: inv.token });
  return { id: s.user.id as string, email, token: s.accessToken as string, role };
}

let owner;
try { owner = await call('/auth/signup', 'POST', undefined, { email: `owner@${D}`, password: PASSWORD, name: 'Olivia Owner', orgName: 'RouteSphere Demo Logistics' }); }
catch (e: any) { if (e.status === 409) { console.log('Demo org already seeded. Nothing to do.'); process.exit(0); } throw e; }
const orgId = owner.organization.id as string; const T = owner.accessToken as string;
const disp = await member(orgId, T, 'Dev Dispatcher', 'dispatcher');
const drv1 = await member(orgId, T, 'Ravi Driver', 'driver');
const wop = await member(orgId, T, 'Wes Warehouse', 'warehouse_operator');
const cust = await member(orgId, T, 'Chris Customer', 'customer');
const fleet = await member(orgId, T, 'Farah Fleet', 'fleet_admin');
await member(orgId, T, 'Aud Itor', 'auditor');
// second driver has a distinct email
const inv2 = await call(`/orgs/${orgId}/invitations`, 'POST', T, { email: `driver2@${D}`, role: 'driver' });
const s2 = await call('/auth/signup', 'POST', undefined, { email: `driver2@${D}`, password: PASSWORD, name: 'Sana Driver', orgName: 'Sana personal' });
await call('/invitations/accept', 'POST', s2.accessToken, { token: inv2.token });
const drv2 = { id: s2.user.id as string, email: `driver2@${D}`, token: s2.accessToken as string, role: 'driver' };

const w1 = await call(`/orgs/${orgId}/fleet/warehouses`, 'POST', T, { code: 'PNQ-HUB', name: 'Pune Central Hub', address: 'Hadapsar Industrial Estate, Pune', lat: 18.5089, lng: 73.9260 });
const w2 = await call(`/orgs/${orgId}/fleet/warehouses`, 'POST', T, { code: 'PNQ-WEST', name: 'Pune West Depot', address: 'Hinjewadi Phase 2, Pune', lat: 18.5913, lng: 73.7389 });
const v1 = await call(`/orgs/${orgId}/fleet/vehicles`, 'POST', T, { plate: 'MH12-RS-1001', kind: 'van', capacityKg: 800, homeWarehouseId: w1.id });
const v2 = await call(`/orgs/${orgId}/fleet/vehicles`, 'POST', T, { plate: 'MH12-RS-2002', kind: 'truck', capacityKg: 3000, homeWarehouseId: w2.id });
await call(`/orgs/${orgId}/fleet/vehicles`, 'POST', T, { plate: 'MH12-RS-3003', kind: 'bike', capacityKg: 30, homeWarehouseId: w1.id });
const d1 = await call(`/orgs/${orgId}/fleet/drivers`, 'POST', T, { userId: drv1.id, name: 'Ravi Driver', licenseNo: 'MH12-DL-0001', vehicleId: v1.id });
const d2 = await call(`/orgs/${orgId}/fleet/drivers`, 'POST', T, { userId: drv2.id, name: 'Sana Driver', licenseNo: 'MH12-DL-0002', vehicleId: v2.id });
await call(`/orgs/${orgId}/fleet/maintenance`, 'POST', fleet.token, { vehicleId: v1.id, kind: 'service', description: 'Synthetic 10,000 km service: oil, filters, brake check', dueDate: iso(3 * 1440).slice(0, 10) });
await call(`/orgs/${orgId}/fleet/maintenance`, 'POST', fleet.token, { vehicleId: v2.id, kind: 'tyres', description: 'Rotate tyres and check pressure', dueDate: iso(10 * 1440).slice(0, 10) });

const places = [['Koregaon Park, Pune', 18.5362, 73.8930], ['Viman Nagar, Pune', 18.5679, 73.9143], ['Kothrud, Pune', 18.5074, 73.8077], ['Baner, Pune', 18.5590, 73.7868], ['Aundh, Pune', 18.5580, 73.8075], ['Magarpatta, Pune', 18.5158, 73.9272], ['Shivajinagar, Pune', 18.5308, 73.8475], ['Wakad, Pune', 18.5987, 73.7688]] as const;
const notes = ['Fragile glassware, keep upright.', 'Customer prefers delivery after 6pm.', 'Pallet: forklift needed at dock 4.', 'Cold-chain medicine, keep below 8 degrees.', 'Call before arrival.', 'Leave with security if unavailable.', 'Heavy: two-person lift.', 'Return to sender after two failed attempts.'];
const ships: any[] = [];
for (const [i, p] of places.entries()) {
  ships.push(await call(`/orgs/${orgId}/shipments`, 'POST', disp.token, { reference: `RS-1${String(i).padStart(3, '0')}`, originWarehouseId: i % 2 ? w2.id : w1.id, customerId: i < 4 ? cust.id : undefined, destAddress: p[0], destLat: p[1], destLng: p[2], weightKg: 20 + i * 15, windowStart: iso(i === 7 ? -300 : 60), windowEnd: iso(i === 7 ? -120 : 240 + i * 30), notes: notes[i] }));
}
const assign = async (s: any, d: any, v: any) => call(`/orgs/${orgId}/shipments/${s.id}/assign`, 'POST', disp.token, { version: s.version, driverId: d.id, vehicleId: v.id });
const st = (s: any, tok: string, status: string, e: string) => call(`/orgs/${orgId}/shipments/${s.id}/status`, 'POST', tok, { status, eventId: e });
for (const i of [0, 1, 2, 3]) await assign(ships[i], d1, v1);
for (const i of [4, 7]) await assign(ships[i], d2, v2);
for (const i of [0, 1, 2]) { await st(ships[i], drv1.token, 'picked_up', `seed-p${i}`); await st(ships[i], drv1.token, 'in_transit', `seed-t${i}`); }
await st(ships[0], drv1.token, 'out_for_delivery', 'seed-o0');
await call(`/orgs/${orgId}/shipments/${ships[0].id}/proof`, 'POST', drv1.token, { recipientName: 'Chris Customer', signatureSha256: 'b'.repeat(64) });
await st(ships[1], drv1.token, 'out_for_delivery', 'seed-o1');
await st(ships[4], wop.token, 'picked_up', 'seed-p4');
await call(`/orgs/${orgId}/shipments/${ships[5].id}/label`, 'POST', disp.token);
// simulated GPS trail (plus one duplicate and one late event to demonstrate the capstone)
const trail = (v: any, lat: number, lng: number, n: number) => Array.from({ length: n }, (_, k) => ({ eventId: `seed-${v.plate}-${k}`, vehicleId: v.id, lat: lat + k * 0.004, lng: lng + k * 0.003, speedKmh: 28, recordedAt: iso(-60 + k * 5) }));
await call(`/orgs/${orgId}/tracking/gps`, 'POST', drv1.token, { events: trail(v1, 18.510, 73.880, 10) });
await call(`/orgs/${orgId}/tracking/gps`, 'POST', drv2.token, { events: trail(v2, 18.590, 73.740, 8) });
await call(`/orgs/${orgId}/tracking/gps`, 'POST', drv1.token, { events: [trail(v1, 18.510, 73.880, 10)[3]!, { eventId: 'seed-late-1', vehicleId: v1.id, lat: 18.49, lng: 73.86, recordedAt: iso(-90) }] });
await call(`/orgs/${orgId}/dispatch/detect-delays`, 'POST', disp.token);
await call(`/orgs/${orgId}/ai/reindex`, 'POST', T).catch(() => console.log('AI reindex skipped (AI disabled?)'));

console.log(`\nSeeded RouteSphere Demo Logistics. Password for every demo login: ${PASSWORD}`);
for (const p of [{ role: 'owner', email: `owner@${D}` }, disp, drv1, drv2, wop, cust, fleet, { role: 'auditor', email: `auditor@${D}` }]) console.log(`  ${p.role.padEnd(20)} ${p.email}`);
