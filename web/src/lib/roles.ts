export type Role = 'owner' | 'project_manager' | 'member' | 'auditor' | 'dispatcher' | 'driver' | 'warehouse_operator' | 'customer' | 'fleet_admin';
export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', project_manager: 'Manager (legacy)', member: 'Member (legacy)', auditor: 'Auditor', dispatcher: 'Dispatcher', driver: 'Driver', warehouse_operator: 'Warehouse operator', customer: 'Customer', fleet_admin: 'Fleet administrator' };

export interface NavItem { href: string; label: string; roles: Role[] }
const ALL: Role[] = ['owner', 'project_manager', 'member', 'auditor', 'dispatcher', 'driver', 'warehouse_operator', 'customer', 'fleet_admin'];
// Navigation differs per role. This is UX only: the Express API enforces every permission (and row scope) server-side.
export const ORG_NAV: NavItem[] = [
  { href: '', label: 'Overview', roles: ALL },
  { href: '/dispatch', label: 'Dispatch board', roles: ['owner', 'dispatcher'] },
  { href: '/shipments', label: 'Shipments', roles: ['owner', 'dispatcher', 'warehouse_operator', 'fleet_admin', 'auditor', 'driver', 'customer'] },
  { href: '/driver', label: 'My deliveries', roles: ['driver'] },
  { href: '/track', label: 'Track my shipment', roles: ['customer'] },
  { href: '/warehouse', label: 'Warehouse', roles: ['owner', 'warehouse_operator', 'dispatcher'] },
  { href: '/fleet', label: 'Fleet', roles: ['owner', 'fleet_admin', 'dispatcher', 'auditor'] },
  { href: '/assistant', label: 'AI assistant', roles: ALL },
  { href: '/analytics', label: 'Analytics', roles: ['owner', 'dispatcher', 'fleet_admin', 'auditor'] },
  { href: '/team', label: 'Teams', roles: ['owner', 'project_manager', 'member', 'auditor'] },
  { href: '/notifications', label: 'Notifications', roles: ['owner', 'project_manager', 'member', 'dispatcher', 'driver', 'warehouse_operator', 'customer', 'fleet_admin'] },
  { href: '/invitations', label: 'Invitations', roles: ['owner'] },
  { href: '/audit', label: 'Audit log', roles: ['owner', 'auditor'] },
];
export const navFor = (role: Role) => ORG_NAV.filter((n) => n.roles.includes(role));

type Action = 'project:write' | 'task:create' | 'task:edit_any' | 'task:edit_own' | 'comment' | 'team:write' | 'invite' | 'audit'
  | 'shipment:create' | 'shipment:assign' | 'shipment:status' | 'pod' | 'fleet:write' | 'maintenance' | 'warehouse:write' | 'route:plan' | 'agent';
const PERMS: Record<Role, Action[]> = {
  owner: ['project:write', 'task:create', 'task:edit_any', 'task:edit_own', 'comment', 'team:write', 'invite', 'audit', 'shipment:create', 'shipment:assign', 'shipment:status', 'pod', 'fleet:write', 'maintenance', 'warehouse:write', 'route:plan', 'agent'],
  project_manager: ['project:write', 'task:create', 'task:edit_any', 'task:edit_own', 'comment', 'team:write'],
  member: ['task:create', 'task:edit_own', 'comment'],
  auditor: ['audit'],
  dispatcher: ['shipment:create', 'shipment:assign', 'shipment:status', 'route:plan', 'agent'],
  driver: ['shipment:status', 'pod'],
  warehouse_operator: ['shipment:create', 'shipment:status', 'warehouse:write'],
  customer: [],
  fleet_admin: ['fleet:write', 'maintenance', 'agent'],
};
export const can = (role: Role, a: Action) => PERMS[role]?.includes(a) ?? false;

// Mirrors the server-side shipment state machine (api/src/domain/shipmentStatus.ts)
export const SHIPMENT_STATUSES = ['created', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cancelled'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export const SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  created: ['assigned', 'cancelled'], assigned: ['created', 'picked_up', 'cancelled'], picked_up: ['in_transit'], in_transit: ['out_for_delivery', 'failed'],
  out_for_delivery: ['delivered', 'failed'], failed: ['out_for_delivery', 'returned'], delivered: [], returned: [], cancelled: [],
};
/** Next statuses a role may set from the UI (assign + delivered have their own forms). */
const ROLE_TARGETS: Partial<Record<Role, ShipmentStatus[]>> = {
  owner: ['picked_up', 'in_transit', 'out_for_delivery', 'failed', 'returned', 'cancelled'], dispatcher: ['picked_up', 'in_transit', 'out_for_delivery', 'failed', 'returned', 'cancelled'],
  driver: ['picked_up', 'in_transit', 'out_for_delivery', 'failed'], warehouse_operator: ['picked_up', 'returned'],
};
export const nextStatuses = (role: Role, from: ShipmentStatus): ShipmentStatus[] => SHIPMENT_TRANSITIONS[from].filter((s) => ROLE_TARGETS[role]?.includes(s));
// legacy template exports kept for the generic ConflictDialog/types
export const STATUSES = ['todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];
export const label = (s: string) => s.replace(/_/g, ' ');
