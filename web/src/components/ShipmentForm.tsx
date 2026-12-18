'use client';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { shipmentCreateSchema } from '@/lib/schemas';
import type { Warehouse } from '@/lib/types';
import { FormError, SelectField, SubmitButton, TextField, useZodForm } from './Form';

/** Create-shipment form. Client validation is for usability; the API re-validates and geocodes (mock) the address. */
export function ShipmentForm({ orgId, onCreated }: { orgId: string; onCreated: () => void }) {
  const wh = useQuery({ queryKey: ['warehouses', orgId], queryFn: () => api<{ data: Warehouse[] }>(`orgs/${orgId}/fleet/warehouses`).then((r) => r.data) });
  const f = useZodForm(shipmentCreateSchema, { reference: '', originWarehouseId: '', destAddress: '', weightKg: '', windowEnd: '' });
  const submit = f.handleSubmit(async (d) => {
    try {
      await api(`orgs/${orgId}/shipments`, { method: 'POST', body: { ...d, windowEnd: d.windowEnd ? new Date(d.windowEnd).toISOString() : undefined } });
      f.reset(); onCreated();
    } catch (e) { throw new Error(errorMessage(e)); }
  });
  return (
    <form onSubmit={submit} noValidate className="grid gap-3 md:grid-cols-5" aria-label="Create shipment">
      <TextField label="Reference" name="reference" value={f.values.reference!} onChange={(v) => f.set('reference', v.toUpperCase())} error={f.errors.reference} />
      <SelectField label="Origin warehouse" name="originWarehouseId" value={f.values.originWarehouseId!} onChange={(v) => f.set('originWarehouseId', v)} error={f.errors.originWarehouseId} options={[{ value: '', label: 'Choose…' }, ...(wh.data ?? []).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))]} />
      <TextField label="Destination address" name="destAddress" value={f.values.destAddress!} onChange={(v) => f.set('destAddress', v)} error={f.errors.destAddress} hint="Geocoded by the mock geocoder" />
      <TextField label="Weight (kg)" name="weightKg" type="number" value={f.values.weightKg!} onChange={(v) => f.set('weightKg', v)} error={f.errors.weightKg} />
      <TextField label="Deliver by" name="windowEnd" type="datetime-local" value={f.values.windowEnd!} onChange={(v) => f.set('windowEnd', v)} error={f.errors.windowEnd} />
      <div className="md:col-span-5 flex items-center gap-3"><SubmitButton busy={f.submitting}>Create shipment</SubmitButton><FormError message={f.formError} /></div>
    </form>
  );
}
