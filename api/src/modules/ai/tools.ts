// Tool registry (MCP-compatible shape: name, description, inputSchema). Only these tools exist; nothing takes a URL, SQL or shell string.
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../../db/pool';
import { can, type Permission, type Role } from '../../domain/rbac';
import { tasksService } from '../tasks/tasks.service';
import { shipmentScope } from '../logistics/common';
import { createMaintenance } from '../logistics/fleet.routes';

export interface ToolCtx { orgId: string; userId: string; role: Role; requestId?: string; db?: PoolClient }
export interface Tool { name: string; description: string; access: 'read' | 'write'; permission: Permission; schema: z.ZodType<any>; run(ctx: ToolCtx, args: any): Promise<unknown> }
const uuid = z.string().uuid();

export const TOOLS: Tool[] = [
  { name: 'search_tasks', description: 'Find tasks by words in the title (read-only).', access: 'read', permission: 'task:read',
    schema: z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(20).optional() }).strict(),
    async run(c, a) { const r = await (c.db ?? pool).query(`SELECT id,title,status,priority FROM tasks WHERE org_id=$1 AND title ILIKE $2 ORDER BY created_at DESC LIMIT $3`, [c.orgId, `%${a.query.replace(/[%_\\]/g, '\\$&')}%`, a.limit ?? 10]); return { tasks: r.rows }; } },
  { name: 'get_project_summary', description: 'Task counts per status for one project (read-only).', access: 'read', permission: 'project:read',
    schema: z.object({ projectId: uuid }).strict(),
    async run(c, a) { const r = await (c.db ?? pool).query(`SELECT status, count(*)::int AS n FROM tasks WHERE org_id=$1 AND project_id=$2 GROUP BY status`, [c.orgId, a.projectId]); return { byStatus: Object.fromEntries(r.rows.map((x) => [x.status, x.n])) }; } },
  { name: 'create_task', description: 'Create a task in a project (WRITE: requires human approval).', access: 'write', permission: 'task:create',
    schema: z.object({ projectId: uuid, title: z.string().trim().min(1).max(300), priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(), dueDate: z.string().date().optional() }).strict(),
    async run(c, a) { const t = await tasksService.create(c.orgId, { userId: c.userId, role: c.role, requestId: c.requestId }, a, c.db); return { taskId: t.id, title: t.title }; } },
  // ---- RouteSphere logistics tools
  { name: 'search_shipments', description: 'Find shipments by reference or status, respecting the caller\'s row scope (read-only).', access: 'read', permission: 'shipment:read',
    schema: z.object({ query: z.string().trim().max(40).optional(), status: z.enum(['created', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cancelled']).optional(), delayedOnly: z.boolean().optional(), limit: z.number().int().min(1).max(20).optional() }).strict(),
    async run(c, a) {
      const db = c.db ?? pool; const params: unknown[] = [c.orgId]; let w = 's.org_id=$1 AND s.deleted_at IS NULL' + (await shipmentScope(db, { orgId: c.orgId, userId: c.userId, role: c.role }, params));
      if (a.query) { params.push(`%${a.query.replace(/[%_\\]/g, '\\$&')}%`); w += ` AND s.reference ILIKE $${params.length}`; }
      if (a.status) { params.push(a.status); w += ` AND s.status=$${params.length}`; }
      if (a.delayedOnly) w += ' AND s.is_delayed';
      params.push(a.limit ?? 10);
      return { shipments: (await db.query(`SELECT s.id, s.reference, s.status, s.is_delayed, s.eta FROM shipments s WHERE ${w} ORDER BY s.created_at DESC LIMIT $${params.length}`, params)).rows };
    } },
  { name: 'get_fleet_summary', description: 'Vehicle counts by status, delayed shipments and maintenance due in 7 days (read-only).', access: 'read', permission: 'fleet:read',
    schema: z.object({}).strict(),
    async run(c) {
      const db = c.db ?? pool;
      const veh = (await db.query('SELECT status, count(*)::int n FROM vehicles WHERE org_id=$1 GROUP BY status', [c.orgId])).rows;
      const delayed = (await db.query('SELECT count(*)::int n FROM shipments WHERE org_id=$1 AND is_delayed AND deleted_at IS NULL', [c.orgId])).rows[0].n;
      const due = (await db.query(`SELECT count(*)::int n FROM maintenance_records WHERE org_id=$1 AND status='scheduled' AND due_date <= current_date + 7`, [c.orgId])).rows[0].n;
      return { vehiclesByStatus: Object.fromEntries(veh.map((x) => [x.status, x.n])), delayedShipments: delayed, maintenanceDueIn7Days: due };
    } },
  { name: 'create_maintenance', description: 'Schedule a maintenance record for a vehicle (WRITE: requires human approval; idempotent per run step).', access: 'write', permission: 'maintenance:write',
    schema: z.object({ vehicleId: uuid, kind: z.enum(['service', 'repair', 'inspection', 'tyres']), description: z.string().trim().min(1).max(500), dueDate: z.string().date(), idempotencyKey: z.string().min(8).max(80).optional() }).strict(),
    async run(c, a) {
      if (!c.db) throw new Error('write tools run inside the agent step transaction');
      const r = await createMaintenance(c.db, { orgId: c.orgId, userId: c.userId, role: c.role, requestId: c.requestId }, a);
      return { maintenanceId: r.record.id, replayed: r.replayed };
    } },
];
export const getTool = (name: string) => TOOLS.find((t) => t.name === name);
export const toolCatalog = () => TOOLS.map((t) => ({ name: t.name, description: t.description, access: t.access, requiredPermission: t.permission, requiresApproval: t.access === 'write', inputSchema: z.toJSONSchema(t.schema) }));
export const mayUse = (role: Role, t: Tool) => can(role, t.permission);
