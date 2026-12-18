import { z } from 'zod';
import type { Db } from '../../db/pool';
import type { Role } from '../../domain/rbac';

export type Actor = { orgId: string; userId: string; role: Role; requestId?: string };
export const actor = (req: any): Actor => ({ orgId: req.member.orgId, userId: req.auth.userId, role: req.member.role, requestId: req.id });
export const uuid = z.string().uuid();
export const isUuid = (v: unknown): v is string => uuid.safeParse(v).success;
export const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const lat = z.number().min(-90).max(90);
export const lng = z.number().min(-180).max(180);

export async function audit(db: Db, a: Actor, action: string, resourceType: string, resourceId: string, metadata: object = {}, outcome: 'success' | 'denied' | 'failure' = 'success') {
  await db.query(`INSERT INTO audit_logs(org_id,actor_id,action,resource_type,resource_id,outcome,request_id,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [a.orgId, a.userId, action, resourceType, resourceId, outcome, a.requestId ?? null, metadata]);
}

export async function driverIdFor(db: Db, orgId: string, userId: string): Promise<string | null> {
  return (await db.query('SELECT id FROM drivers WHERE org_id=$1 AND user_id=$2 AND active', [orgId, userId])).rows[0]?.id ?? null;
}

/**
 * Row-level visibility for shipments (A04). Returns an extra SQL predicate on alias `s` and pushes its params.
 * driver   -> only shipments assigned to them; customer -> only their own; others -> whole org (permission already checked).
 */
export async function shipmentScope(db: Db, a: Actor, params: unknown[]): Promise<string> {
  if (a.role === 'driver') { params.push((await driverIdFor(db, a.orgId, a.userId)) ?? '00000000-0000-0000-0000-000000000000'); return ` AND s.driver_id=$${params.length}`; }
  if (a.role === 'customer') { params.push(a.userId); return ` AND s.customer_id=$${params.length}`; }
  return '';
}
