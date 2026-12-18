'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormError, SelectField, SubmitButton, TextField, useZodForm } from '@/components/Form';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, PageHeader, StatCard, StatusBadge } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { can } from '@/lib/roles';
import { maintenanceFormSchema, vehicleSchema } from '@/lib/schemas';
import type { Driver, Page, Vehicle } from '@/lib/types';

interface Mnt { id: string; plate: string; kind: string; description: string; due_date: string; status: string }
export default function FleetPage() {
  const { orgId, role } = useOrg(); const qc = useQueryClient();
  const v = useQuery({ queryKey: ['vehicles', orgId], queryFn: () => api<Page<Vehicle>>(`orgs/${orgId}/fleet/vehicles?limit=100`).then((r) => r.data) });
  const d = useQuery({ queryKey: ['drivers', orgId], queryFn: () => api<{ data: Driver[] }>(`orgs/${orgId}/fleet/drivers`).then((r) => r.data) });
  const m = useQuery({ queryKey: ['maintenance', orgId], queryFn: () => api<{ data: Mnt[] }>(`orgs/${orgId}/fleet/maintenance`).then((r) => r.data) });
  const vf = useZodForm(vehicleSchema, { plate: '', kind: 'van', capacityKg: '' });
  const mf = useZodForm(maintenanceFormSchema, { vehicleId: '', kind: 'service', description: '', dueDate: '' });
  const addV = vf.handleSubmit(async (x) => { try { await api(`orgs/${orgId}/fleet/vehicles`, { method: 'POST', body: x }); vf.reset(); void qc.invalidateQueries({ queryKey: ['vehicles'] }); } catch (e) { throw new Error(errorMessage(e)); } });
  const addM = mf.handleSubmit(async (x) => { try { await api(`orgs/${orgId}/fleet/maintenance`, { method: 'POST', body: x }); mf.reset(); void qc.invalidateQueries({ queryKey: ['maintenance'] }); } catch (e) { throw new Error(errorMessage(e)); } });
  const count = (s: string) => v.data?.filter((x) => x.status === s).length ?? 0;
  return (
    <div className="space-y-6">
      <PageHeader title="Fleet management" subtitle="Vehicles, drivers and maintenance" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><StatCard title="Vehicles" value={v.data?.length ?? '…'} /><StatCard title="Active" value={count('active')} tone="blue" /><StatCard title="In maintenance" value={count('maintenance')} tone="amber" /><StatCard title="Drivers" value={d.data?.length ?? '…'} tone="violet" /></div>
      <Card title="Vehicles">{v.isLoading ? <Loading /> : v.isError ? <ErrorState error={v.error} /> : !v.data!.length ? <Empty title="No vehicles" /> :
        <table className="table"><thead><tr><th>Plate</th><th>Type</th><th>Capacity</th><th>Status</th><th>Driver</th><th>Last position</th></tr></thead><tbody>{v.data!.map((x) => <tr key={x.id}><td className="font-medium">{x.plate}</td><td>{x.kind}</td><td>{Number(x.capacity_kg)} kg</td><td><StatusBadge status={x.status} /></td><td>{x.driver_name ?? '—'}</td><td>{x.position_at ? new Date(x.position_at).toLocaleTimeString() : '—'}</td></tr>)}</tbody></table>}
        {can(role, 'fleet:write') && <form onSubmit={addV} noValidate className="mt-4 grid gap-3 md:grid-cols-4" aria-label="Add vehicle">
          <TextField label="Plate" name="plate" value={vf.values.plate!} onChange={(x) => vf.set('plate', x.toUpperCase())} error={vf.errors.plate} />
          <SelectField label="Type" name="kind" value={vf.values.kind!} onChange={(x) => vf.set('kind', x)} options={[{ value: 'bike', label: 'Bike' }, { value: 'van', label: 'Van' }, { value: 'truck', label: 'Truck' }]} />
          <TextField label="Capacity (kg)" name="capacityKg" type="number" value={vf.values.capacityKg!} onChange={(x) => vf.set('capacityKg', x)} error={vf.errors.capacityKg} />
          <div className="flex items-end gap-2"><SubmitButton busy={vf.submitting}>Add vehicle</SubmitButton><FormError message={vf.formError} /></div></form>}
      </Card>
      <Card title="Drivers">{!d.data?.length ? <Empty title="No drivers" /> : <table className="table"><thead><tr><th>Name</th><th>License</th><th>Vehicle</th></tr></thead><tbody>{d.data.map((x) => <tr key={x.id}><td>{x.name}</td><td>{x.license_no}</td><td>{x.plate ?? '—'}</td></tr>)}</tbody></table>}</Card>
      <Card title="Maintenance">{!m.data?.length ? <Empty title="No maintenance records" /> : <table className="table"><thead><tr><th>Vehicle</th><th>Kind</th><th>Description</th><th>Due</th><th>Status</th></tr></thead><tbody>{m.data.map((x) => <tr key={x.id}><td>{x.plate}</td><td>{x.kind}</td><td>{x.description}</td><td>{x.due_date.slice(0, 10)}</td><td><StatusBadge status={x.status} /></td></tr>)}</tbody></table>}
        {can(role, 'maintenance') && <form onSubmit={addM} noValidate className="mt-4 grid gap-3 md:grid-cols-5" aria-label="Schedule maintenance">
          <SelectField label="Vehicle" name="vehicleId" value={mf.values.vehicleId!} onChange={(x) => mf.set('vehicleId', x)} error={mf.errors.vehicleId} options={[{ value: '', label: 'Choose…' }, ...(v.data ?? []).map((x) => ({ value: x.id, label: x.plate }))]} />
          <SelectField label="Kind" name="kind" value={mf.values.kind!} onChange={(x) => mf.set('kind', x)} options={['service', 'repair', 'inspection', 'tyres'].map((k) => ({ value: k, label: k }))} />
          <TextField label="Description" name="description" value={mf.values.description!} onChange={(x) => mf.set('description', x)} error={mf.errors.description} />
          <TextField label="Due date" name="dueDate" type="date" value={mf.values.dueDate!} onChange={(x) => mf.set('dueDate', x)} error={mf.errors.dueDate} />
          <div className="flex items-end gap-2"><SubmitButton busy={mf.submitting}>Schedule</SubmitButton><FormError message={mf.formError} /></div></form>}
      </Card>
    </div>
  );
}
