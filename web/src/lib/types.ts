import type { Role, Status } from './roles';
export interface Membership { org_id: string; name: string; slug: string; role: Role }
export interface Me { user: { id: string; email: string; name: string }; isPlatformAdmin: boolean; memberships: Membership[] }
export interface Project { id: string; key: string; name: string; description: string; status: string; due_date: string | null; created_at: string }
export interface Task { id: string; project_id: string; title: string; description: string; status: Status; priority: 'low' | 'medium' | 'high' | 'urgent'; assignee_id: string | null; created_by: string; due_date: string | null; version: number; updated_at: string }
export interface Member { id: string; name: string; email: string; role: Role }
export interface Page<T> { data: T[]; meta: { page: number; limit: number; total: number } }
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export interface Shipment { id: string; reference: string; status: import('./roles').ShipmentStatus; dest_address: string; dest_lat: number; dest_lng: number; weight_kg: string; window_start: string | null; window_end: string | null; eta: string | null; is_delayed: boolean; driver_id: string | null; vehicle_id: string | null; customer_id: string | null; origin_warehouse_id: string; driver_name?: string | null; plate?: string | null; label_ref?: string | null; version: number; created_at: string; notes?: string }
export interface Vehicle { id: string; plate: string; kind: string; capacity_kg: string; status: string; driver_name: string | null; lat: number | null; lng: number | null; position_at: string | null; version: number }
export interface Driver { id: string; user_id: string; name: string; license_no: string; vehicle_id: string | null; plate: string | null }
export interface Warehouse { id: string; code: string; name: string; address: string; lat: number; lng: number }
export interface Position { vehicle_id: string; plate: string; lat: number; lng: number; recorded_at: string; age_s: number }
