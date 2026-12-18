// MOCK external providers (clearly labelled). No real maps, SMS or carrier APIs are called.
// Each mock behaves like a real sandbox: deterministic output, per-org rate limit (429), and injectable failures for tests/incident drills.
import { createHash } from 'node:crypto';
import type { Db } from '../db/pool';
import { AppError } from '../lib/errors';
import { integrationCalls } from '../lib/metrics';

export class ProviderLimitError extends AppError { constructor(p: string) { super(503, 'PROVIDER_RATE_LIMITED', `${p} provider rate limit reached. Retry later.`); } }
export class ProviderDownError extends AppError { constructor(p: string) { super(503, 'PROVIDER_UNAVAILABLE', `${p} provider is temporarily unavailable.`); } }

const LIMIT_PER_MIN = Number(process.env.MOCK_PROVIDER_LIMIT_PER_MIN ?? 60);
const windows = new Map<string, number[]>();
let failMode: Record<string, boolean> = {};
export const __setProviderFailure = (provider: string, down: boolean) => { failMode = { ...failMode, [provider]: down }; };
export const __resetProviderLimits = () => windows.clear();

function guard(provider: string, orgId: string) {
  if (failMode[provider]) { integrationCalls.inc({ provider, outcome: 'error' }); throw new ProviderDownError(provider); }
  const k = `${provider}:${orgId}`; const now = Date.now();
  const w = (windows.get(k) ?? []).filter((t) => now - t < 60_000);
  if (w.length >= LIMIT_PER_MIN) { integrationCalls.inc({ provider, outcome: 'rate_limited' }); throw new ProviderLimitError(provider); }
  w.push(now); windows.set(k, w);
}

/** MOCK geocoder: deterministic lat/lng inside a synthetic city box (around Pune, IN) derived from the address hash. */
export function geocode(orgId: string, address: string): { lat: number; lng: number; provider: 'mock-geocoder'; confidence: number } {
  const a = address.trim();
  if (a.length < 3) throw new AppError(422, 'GEOCODE_NOT_FOUND', 'Address could not be geocoded');
  guard('geocoder', orgId);
  const h = createHash('sha256').update(a.toLowerCase()).digest();
  const lat = 18.45 + (h[0]! / 255) * 0.15; const lng = 73.75 + (h[1]! / 255) * 0.2;
  integrationCalls.inc({ provider: 'geocoder', outcome: 'ok' });
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), provider: 'mock-geocoder', confidence: 0.6 };
}

/** MOCK carrier label API. Idempotent per shipment: a retry returns the same label instead of buying a second one. */
export async function createLabel(db: Db, orgId: string, shipment: { id: string; reference: string; weight_kg: string | number }) {
  const prior = (await db.query(`SELECT response FROM integration_calls WHERE org_id=$1 AND provider='label' AND idempotency_key=$2 AND outcome='ok'`, [orgId, shipment.id])).rows[0];
  if (prior) return { ...prior.response, replayed: true };
  try { guard('label', orgId); }
  catch (e) { await db.query(`INSERT INTO integration_calls(org_id,provider,idempotency_key,outcome) VALUES ($1,'label',$2,$3)`, [orgId, shipment.id, e instanceof ProviderLimitError ? 'rate_limited' : 'error']); throw e; }
  const response = { labelRef: `MOCK-LBL-${shipment.reference}`, carrier: 'mock-carrier', weightKg: Number(shipment.weight_kg), mock: true };
  await db.query(`INSERT INTO integration_calls(org_id,provider,idempotency_key,outcome,response) VALUES ($1,'label',$2,'ok',$3) ON CONFLICT DO NOTHING`, [orgId, shipment.id, response]);
  integrationCalls.inc({ provider: 'label', outcome: 'ok' });
  return { ...response, replayed: false };
}

/** MOCK SMS/push channel used by the notification worker. Throws when the drill switch is on, so BullMQ retries + failed_jobs apply. */
export function sendSms(orgId: string, _to: string, _text: string) {
  guard('sms', orgId);
  integrationCalls.inc({ provider: 'sms', outcome: 'ok' });
  return { provider: 'mock-sms', accepted: true };
}
