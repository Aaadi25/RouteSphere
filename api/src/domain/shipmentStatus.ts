export const SHIPMENT_STATUSES = ['created', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cancelled'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
// Mirrors enforce_shipment_transition() in migrations/004_logistics.sql
export const SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  created: ['assigned', 'cancelled'],
  assigned: ['created', 'picked_up', 'cancelled'],
  picked_up: ['in_transit'],
  in_transit: ['out_for_delivery', 'failed'],
  out_for_delivery: ['delivered', 'failed'],
  failed: ['out_for_delivery', 'returned'],
  delivered: [], returned: [], cancelled: [],
};
export const TERMINAL: ShipmentStatus[] = ['delivered', 'returned', 'cancelled'];
export const ACTIVE: ShipmentStatus[] = ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'];
export const canShip = (from: ShipmentStatus, to: ShipmentStatus) => SHIPMENT_TRANSITIONS[from].includes(to);
/** Which role may set which target status (server-side business rule). */
export const STATUS_ROLES: Partial<Record<ShipmentStatus, string[]>> = {
  picked_up: ['owner', 'dispatcher', 'warehouse_operator', 'driver'],
  in_transit: ['owner', 'dispatcher', 'driver'],
  out_for_delivery: ['owner', 'dispatcher', 'driver'],
  delivered: ['owner', 'dispatcher', 'driver'],
  failed: ['owner', 'dispatcher', 'driver'],
  returned: ['owner', 'dispatcher', 'warehouse_operator'],
  cancelled: ['owner', 'dispatcher'],
  created: ['owner', 'dispatcher'],
  assigned: ['owner', 'dispatcher'],
};
