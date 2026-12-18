import { createHash } from 'node:crypto';
import { config } from '../../config';
import { pool } from '../../db/pool';
import { logger } from '../../lib/logger';
import { cosine, getProvider } from './provider';
import { chunkText, redact } from './text';

export type SourceType = 'task' | 'comment' | 'workflow_rule' | 'shipment' | 'maintenance';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function loadSource(orgId: string, type: SourceType, id: string): Promise<{ taskId: string | null; projectId: string | null; shipmentId?: string | null; scope: string; text: string } | null> {
  if (type === 'shipment') { // deleted shipments return null -> chunks are tombstoned
    const s = (await pool.query(`SELECT s.id, s.reference, s.status, s.dest_address, s.weight_kg, s.window_end, s.is_delayed, s.notes, w.name AS wh FROM shipments s JOIN warehouses w ON w.org_id=s.org_id AND w.id=s.origin_warehouse_id WHERE s.org_id=$1 AND s.id=$2 AND s.deleted_at IS NULL`, [orgId, id])).rows[0];
    return s ? { taskId: null, projectId: null, shipmentId: s.id, scope: 'org', text: `Shipment ${s.reference} (status ${s.status}${s.is_delayed ? ', DELAYED' : ''}) from warehouse ${s.wh} to ${s.dest_address}, ${s.weight_kg} kg${s.window_end ? `, deliver by ${new Date(s.window_end).toISOString().slice(0, 16)}` : ''}. ${s.notes ?? ''}` } : null;
  }
  if (type === 'maintenance') { // fleet records are visible to managers only (access_scope)
    const m = (await pool.query(`SELECT m.kind, m.description, m.due_date, m.status, v.plate FROM maintenance_records m JOIN vehicles v ON v.org_id=m.org_id AND v.id=m.vehicle_id WHERE m.org_id=$1 AND m.id=$2 AND m.status <> 'cancelled'`, [orgId, id])).rows[0];
    return m ? { taskId: null, projectId: null, scope: 'managers', text: `Maintenance (${m.kind}, ${m.status}) for vehicle ${m.plate} due ${new Date(m.due_date).toISOString().slice(0, 10)}: ${m.description}` } : null;
  }
  if (type === 'task') {
    const t = (await pool.query('SELECT id,project_id,title,description,status,priority,due_date FROM tasks WHERE org_id=$1 AND id=$2', [orgId, id])).rows[0];
    return t && { taskId: t.id, projectId: t.project_id, scope: 'org', text: `Task "${t.title}" (status ${t.status}, priority ${t.priority}${t.due_date ? `, due ${new Date(t.due_date).toISOString().slice(0, 10)}` : ''}). ${t.description ?? ''}` };
  }
  if (type === 'comment') {
    const c = (await pool.query('SELECT c.task_id, t.project_id, t.title, c.body FROM comments c JOIN tasks t ON t.org_id=c.org_id AND t.id=c.task_id WHERE c.org_id=$1 AND c.id=$2', [orgId, id])).rows[0];
    return c && { taskId: c.task_id, projectId: c.project_id, scope: 'org', text: `Comment on task "${c.title}": ${c.body}` };
  }
  const w = (await pool.query('SELECT project_id,name,trigger_event,enabled FROM workflow_rules WHERE org_id=$1 AND id=$2', [orgId, id])).rows[0];
  return w && w.enabled ? { taskId: null, projectId: w.project_id, scope: 'managers', text: `Workflow rule "${w.name}" runs on ${w.trigger_event}.` } : null;
}

/** (Re)index one source. Unchanged chunks are skipped (content hash); removed/disabled sources are tombstoned. Idempotent. */
export async function indexSource(orgId: string, type: SourceType, id: string): Promise<number> {
  const provider = getProvider(); const ver = provider.embedVersion;
  const src = await loadSource(orgId, type, id);
  if (!src) { await pool.query('UPDATE ai_chunks SET deleted_at=now() WHERE org_id=$1 AND source_type=$2 AND source_id=$3 AND deleted_at IS NULL', [orgId, type, id]); return 0; }
  const chunks = chunkText(redact(src.text));
  const existing = new Map((await pool.query('SELECT chunk_index, content_hash, embedding_version, deleted_at FROM ai_chunks WHERE org_id=$1 AND source_type=$2 AND source_id=$3', [orgId, type, id])).rows.map((r) => [r.chunk_index, r]));
  const todo = chunks.map((content, i) => ({ content, i, h: sha(content) })).filter(({ i, h }) => { const e = existing.get(i); return !e || e.content_hash !== h || e.embedding_version !== ver || e.deleted_at; });
  if (todo.length) {
    const vecs = await provider.embed(todo.map((t) => t.content));
    for (const [k, t] of todo.entries()) {
      await pool.query(`INSERT INTO ai_chunks(org_id,source_type,source_id,task_id,project_id,chunk_index,content,content_hash,embedding,embedding_version,access_scope,deleted_at,updated_at,shipment_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::real[],$10,$11,NULL,now(),$12)
        ON CONFLICT (org_id,source_type,source_id,chunk_index) DO UPDATE SET content=$7,content_hash=$8,embedding=$9::real[],embedding_version=$10,access_scope=$11,task_id=$4,project_id=$5,deleted_at=NULL,updated_at=now(),shipment_id=$12`,
        [orgId, type, id, src.taskId, src.projectId, t.i, t.content, t.h, vecs[k], ver, src.scope, src.shipmentId ?? null]);
    }
  }
  await pool.query('UPDATE ai_chunks SET deleted_at=now() WHERE org_id=$1 AND source_type=$2 AND source_id=$3 AND chunk_index >= $4 AND deleted_at IS NULL', [orgId, type, id, chunks.length]);
  return todo.length;
}

/** Fire-and-forget after a business transaction commits. AI problems must never fail or slow the core workflow. */
const pending = new Set<string>();
export function scheduleIndex(orgId: string, type: SourceType, id: string) {
  if (!config.AI_ENABLED) return;
  const key = `${orgId}:${type}:${id}`; if (pending.has(key)) return; pending.add(key);
  setTimeout(() => { pending.delete(key); indexSource(orgId, type, id).catch((e) => logger.warn({ err: e?.message, orgId, type }, 'ai index skipped')); }, 50).unref();
}

export async function reindexOrg(orgId: string) {
  let n = 0;
  for (const [type, sql] of [['task', 'SELECT id FROM tasks WHERE org_id=$1'], ['comment', 'SELECT id FROM comments WHERE org_id=$1'], ['workflow_rule', 'SELECT id FROM workflow_rules WHERE org_id=$1'], ['shipment', 'SELECT id FROM shipments WHERE org_id=$1'], ['maintenance', 'SELECT id FROM maintenance_records WHERE org_id=$1']] as const)
    for (const r of (await pool.query(sql, [orgId])).rows) n += await indexSource(orgId, type, r.id);
  return { embeddedChunks: n };
}

export interface Hit { n: number; sourceType: SourceType; sourceId: string; taskId: string | null; projectId: string | null; shipmentId: string | null; content: string; score: number }
/** Tenant, role, lifecycle and source-existence filters run in SQL BEFORE any similarity is computed, so out-of-scope records can never rank. */
export async function retrieve(orgId: string, role: string, query: string, opts: { projectId?: string; k?: number; minScore?: number; userId?: string } = {}): Promise<Hit[]> {
  const provider = getProvider();
  const [qv] = await provider.embed([redact(query)]);
  const scopes = ['owner', 'project_manager', 'dispatcher', 'fleet_admin'].includes(role) ? ['org', 'managers'] : ['org'];
  if (role === 'customer' || role === 'driver') { // row-scoped roles: only shipments they may see via the normal API
    if (!opts.userId) return [];
  }
  const params: unknown[] = [orgId, scopes, provider.embedVersion]; if (opts.projectId) params.push(opts.projectId);
  let rowScope = '';
  if (role === 'customer') { params.push(opts.userId); rowScope = ` AND c.source_type='shipment' AND EXISTS (SELECT 1 FROM shipments s WHERE s.org_id=c.org_id AND s.id=c.source_id AND s.customer_id=$${params.length})`; }
  if (role === 'driver') { params.push(opts.userId); rowScope = ` AND c.source_type='shipment' AND EXISTS (SELECT 1 FROM shipments s JOIN drivers d ON d.org_id=s.org_id AND d.id=s.driver_id WHERE s.org_id=c.org_id AND s.id=c.source_id AND d.user_id=$${params.length})`; }
  const rows = (await pool.query(`SELECT c.source_type, c.source_id, c.task_id, c.project_id, c.shipment_id, c.content, c.embedding FROM ai_chunks c
    WHERE c.org_id=$1 AND c.deleted_at IS NULL AND (c.retention_until IS NULL OR c.retention_until > now()) AND c.access_scope = ANY($2) AND c.embedding_version=$3
      ${opts.projectId ? 'AND c.project_id=$4' : ''}${rowScope}
      AND CASE c.source_type
        WHEN 'task' THEN EXISTS (SELECT 1 FROM tasks t WHERE t.org_id=c.org_id AND t.id=c.source_id)
        WHEN 'comment' THEN EXISTS (SELECT 1 FROM comments m WHERE m.org_id=c.org_id AND m.id=c.source_id)
        WHEN 'workflow_rule' THEN EXISTS (SELECT 1 FROM workflow_rules w WHERE w.org_id=c.org_id AND w.id=c.source_id AND w.enabled)
        WHEN 'shipment' THEN EXISTS (SELECT 1 FROM shipments s WHERE s.org_id=c.org_id AND s.id=c.source_id AND s.deleted_at IS NULL)
        WHEN 'maintenance' THEN EXISTS (SELECT 1 FROM maintenance_records m WHERE m.org_id=c.org_id AND m.id=c.source_id AND m.status <> 'cancelled')
        ELSE false END
    ORDER BY c.updated_at DESC LIMIT 3000`, params)).rows;
  return rows.map((r) => ({ sourceType: r.source_type, sourceId: r.source_id, taskId: r.task_id, projectId: r.project_id, shipmentId: r.shipment_id, content: r.content, score: cosine(qv!, r.embedding as number[]) }))
    .filter((h) => h.score >= (opts.minScore ?? 0.2)).sort((a, b) => b.score - a.score).slice(0, opts.k ?? 5).map((h, i) => ({ ...h, n: i + 1 }));
}
