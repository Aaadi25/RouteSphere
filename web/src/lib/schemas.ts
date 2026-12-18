import { z } from 'zod';

// Client-side validation is for usability ONLY. The API re-validates everything.
export const loginSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), password: z.string().min(1, 'Password is required') });
export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  orgName: z.string().trim().min(2, 'Organization name must be at least 2 characters').max(120),
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
});
const num = (min: number, max: number, msg: string) => z.coerce.number({ message: msg }).min(min, msg).max(max, msg);
export const shipmentCreateSchema = z.object({
  reference: z.string().trim().regex(/^[A-Z0-9-]{3,24}$/, 'Reference: 3-24 characters, A-Z, 0-9 and -'),
  originWarehouseId: z.string({ message: 'Choose a warehouse' }).uuid('Choose a warehouse'),
  destAddress: z.string({ message: 'Destination address is required' }).trim().min(3, 'Destination address is required').max(300),
  weightKg: num(0.01, 40000, 'Weight must be between 0.01 and 40000 kg'),
  windowEnd: z.string().optional(),
  customerId: z.string().uuid().optional(),
});
export const podFormSchema = z.object({ recipientName: z.string().trim().min(1, 'Recipient name is required').max(120) });
export const vehicleSchema = z.object({ plate: z.string().trim().min(2, 'Plate is required').max(20), kind: z.enum(['bike', 'van', 'truck']), capacityKg: num(1, 40000, 'Capacity must be 1-40000 kg') });
export const maintenanceFormSchema = z.object({ vehicleId: z.string({ message: 'Choose a vehicle' }).uuid('Choose a vehicle'), kind: z.enum(['service', 'repair', 'inspection', 'tyres']), description: z.string().trim().min(1, 'Description is required').max(2000), dueDate: z.string({ message: 'Pick a due date' }).date('Pick a due date') });
export const warehouseFormSchema = z.object({ code: z.string().trim().regex(/^[A-Z0-9-]{2,12}$/, 'Code: 2-12 chars A-Z, 0-9, -'), name: z.string().trim().min(1, 'Name is required').max(160), address: z.string().trim().min(3, 'Address is required').max(300) });
export const inviteSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), role: z.enum(['dispatcher', 'driver', 'warehouse_operator', 'customer', 'fleet_admin', 'auditor', 'project_manager', 'member']) });
export const nameSchema = z.object({ name: z.string().trim().min(1, 'Name is required').max(120) });
export const commentSchema = z.object({ body: z.string().trim().min(1, 'Write something first').max(10000) });
