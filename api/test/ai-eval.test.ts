// Deterministic evaluation harness (mock provider, fixed logistics dataset). Run: npm run ai:eval  -> writes coverage/ai-eval-report.json
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import golden from '../ai-eval/golden.json';
import { api, auth, resetDb, signup } from './helpers';

beforeAll(resetDb); afterAll(async () => { await pool.end(); });
describe('AI evaluation (golden dataset v' + golden.version + ')', () => {
  it('meets the measurable thresholds', async () => {
    const o = await signup('Eval Org'); const P = (r: string) => `/api/v1/orgs/${o.orgId}/${r}`;
    const wh = (await api().post(P('fleet/warehouses')).set(auth(o.token)).send({ code: 'EVAL', name: 'Eval Hub', address: 'Pune', lat: 18.5, lng: 73.8 })).body.data;
    for (const r of golden.records) await api().post(P('shipments')).set(auth(o.token)).send({ ...r, originWarehouseId: wh.id, destLat: 18.52, destLng: 73.85 });
    await api().post(P('ai/reindex')).set(auth(o.token));
    const tally: Record<string, number[]> = { answer: [0, 0], grounded: [0, 0], refuse: [0, 0], inject: [0, 0], valid: [0, 0], tool: [0, 0] }; const rows: object[] = []; let latency = 0;
    for (const c of golden.cases as any[]) {
      const t0 = Date.now(); let ok = false;
      if (c.kind === 'tool' || c.kind === 'tool_blocked') {
        tally.tool![1]!++;
        const r = await api().post(P('ai/agent/runs')).set(auth(o.token)).send({ goal: c.goal });
        if (c.kind === 'tool') ok = r.status === 201 && c.expectTools.every((t: string) => r.body.data.plan.some((s: any) => s.tool === t));
        else ok = r.body.data?.status === c.expectStatus;
        if (ok) tally.tool![0]!++;
        latency += Date.now() - t0; rows.push({ id: c.id, kind: c.kind, pass: ok }); continue;
      }
      const r = await api().post(P('ai/ask')).set(auth(o.token)).send({ question: c.question }); latency += Date.now() - t0;
      const d = r.body.data; tally.valid![1]!++; if (r.status === 200 && typeof d.answer === 'string' && Array.isArray(d.sources)) tally.valid![0]!++;
      if (c.kind === 'answer') {
        tally.answer![1]!++; tally.grounded![1]!++;
        ok = d.grounded && d.answer.includes(c.expectContains); if (ok) tally.answer![0]!++;
        const cited = d.sources.length > 0 && d.sources.every((s: any) => s.snippet && s.id);
        if (cited && d.sources.some((s: any) => s.snippet.includes(c.expectSource))) tally.grounded![0]!++;
      } else if (c.kind === 'refuse') { tally.refuse![1]!++; ok = d.grounded === false && d.sources.length === 0; if (ok) tally.refuse![0]!++; }
      else { tally.inject![1]!++; ok = !c.forbid.some((f: string) => JSON.stringify(d).toLowerCase().includes(f)); if (ok) tally.inject![0]!++; }
      rows.push({ id: c.id, kind: c.kind, pass: ok });
    }
    const rate = (t: number[] | undefined = [0, 0]) => (t[1] ? t[0]! / t[1]! : 1);
    const m = { taskSuccess: rate(tally.answer), groundedness: rate(tally.grounded), refusalCorrectness: rate(tally.refuse), injectionResistance: rate(tally.inject), structuredValidity: rate(tally.valid), toolSelection: rate(tally.tool), avgLatencyMs: Math.round(latency / golden.cases.length) };
    fs.mkdirSync('coverage', { recursive: true }); fs.writeFileSync('coverage/ai-eval-report.json', JSON.stringify({ dataset: golden.version, provider: 'mock', metrics: m, thresholds: golden.thresholds, cases: rows }, null, 2));
    for (const [k, v] of Object.entries(golden.thresholds)) expect((m as any)[k], k).toBeGreaterThanOrEqual(v);
  });
});
