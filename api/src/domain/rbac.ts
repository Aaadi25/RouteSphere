export type Role = 'owner' | 'project_manager' | 'member' | 'auditor' | 'dispatcher' | 'driver' | 'warehouse_operator' | 'customer' | 'fleet_admin';
export type Permission = 'project:read' | 'project:write' | 'task:read' | 'task:create' | 'task:update_any' | 'task:update_own' | 'comment:create' | 'audit:read' | 'member:manage' | 'team:write'
  | 'shipment:read' | 'shipment:write' | 'shipment:assign' | 'shipment:status' | 'pod:write' | 'tracking:ingest' | 'location:history' | 'fleet:read' | 'fleet:write' | 'maintenance:write' | 'route:plan' | 'warehouse:write';
const LEGACY: Permission[] = ['project:read', 'project:write', 'task:read', 'task:create', 'task:update_any', 'task:update_own', 'comment:create', 'audit:read', 'member:manage', 'team:write'];
const LOGI: Permission[] = ['shipment:read', 'shipment:write', 'shipment:assign', 'shipment:status', 'pod:write', 'tracking:ingest', 'location:history', 'fleet:read', 'fleet:write', 'maintenance:write', 'route:plan', 'warehouse:write'];
// Least privilege per RouteSphere role. Row-level scoping (driver = assigned only, customer = own only) is applied in the services.
export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set([...LEGACY, ...LOGI]),
  project_manager: new Set<Permission>(['project:read', 'project:write', 'task:read', 'task:create', 'task:update_any', 'task:update_own', 'comment:create', 'team:write']),
  member: new Set<Permission>(['project:read', 'task:read', 'task:create', 'task:update_own', 'comment:create']),
  auditor: new Set<Permission>(['project:read', 'task:read', 'audit:read', 'shipment:read', 'fleet:read']), // strictly read-only
  dispatcher: new Set<Permission>(['shipment:read', 'shipment:write', 'shipment:assign', 'shipment:status', 'location:history', 'fleet:read', 'route:plan', 'project:read', 'task:read']),
  driver: new Set<Permission>(['shipment:read', 'shipment:status', 'pod:write', 'tracking:ingest']),
  warehouse_operator: new Set<Permission>(['shipment:read', 'shipment:write', 'shipment:status', 'fleet:read', 'warehouse:write']),
  customer: new Set<Permission>(['shipment:read']),
  fleet_admin: new Set<Permission>(['fleet:read', 'fleet:write', 'maintenance:write', 'location:history', 'shipment:read', 'project:write', 'task:read']),
};
export const can = (role: Role, p: Permission) => ROLE_PERMISSIONS[role]?.has(p) ?? false;
