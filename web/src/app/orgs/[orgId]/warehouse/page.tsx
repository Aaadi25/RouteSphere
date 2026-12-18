'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { FormError, SubmitButton, TextField, useZodForm } from '@/components/Form';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, PageHeader, StatCard, StatusBadge } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { can } from '@/lib/roles';
import { warehouseFormSchema } from '@/lib/schemas';
import type { Warehouse } from '@/lib/types';

interface Dash { byStatus: { status: string; n: number; kg: number }[]; awaitingPickup: { id: string; reference: string; status: string; weight_kg: string }[] }
export default function WarehousePage() {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const [sel, setSel] = useState('');
  const list = useQuery({ queryKey: ['warehouses', orgId], queryFn: () => api<{ data: Warehouse[] }>(`orgs/${orgId}/fleet/warehouses`).then((r) => r.data) });
  const id = sel || list.data?.[0]?.id || '';
  const dash = useQuery({ queryKey: ['warehouse-dash', orgId, id], enabled: !!id, queryFn: () => api<{ data: Dash }>(`orgs/${orgId}/fleet/warehouses/${id}/dashboard`).then((r) => r.data) });
  const f = useZodForm(warehouseFormSchema, { code: '', name: '', address: '' });
  const submit = f.handleSubmit(async (d) => { try { await api(`orgs/${orgId}/fleet/warehouses`, { method: 'POST', body: d }); f.reset(); void qc.invalidateQueries({ queryKey: ['warehouses'] }); } catch (e) { throw new Error(errorMessage(e)); } });
  const n = (s: string) => dash.data?.byStatus.find((x) => x.status === s)?.n ?? 0;
  return (
    <div className="space-y-6">
      <PageHeader title="Warehouse dashboard" action={<label className="text-sm">Warehouse<select className="input ml-2" value={id} onChange={(e) => setSel(e.target.value)}>{list.data?.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>} />
      {list.isLoading ? <Loading /> : list.isError ? <ErrorState error={list.error} /> : !list.data!.length ? <Empty title="No warehouses yet" /> : <>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><StatCard title="Awaiting pickup" value={n('created') + n('assigned')} tone="amber" /><StatCard title="Picked up" value={n('picked_up')} tone="blue" /><StatCard title="Delivered" value={n('delivered')} tone="teal" /><StatCard title="Outbound kg" value={Math.round(dash.data?.byStatus.reduce((a, b) => a + b.kg, 0) ?? 0)} tone="violet" /></div>
        <Card title="Awaiting pickup">{!dash.data?.awaitingPickup.length ? <Empty title="Nothing waiting" /> : <table className="table"><thead><tr><th>Reference</th><th>Status</th><th>Weight</th></tr></thead><tbody>{dash.data.awaitingPickup.map((s) => <tr key={s.id}><td><Link className="text-brand-700 hover:underline" href={`/orgs/${orgId}/shipments/${s.id}`}>{s.reference}</Link></td><td><StatusBadge status={s.status} /></td><td>{Number(s.weight_kg)} kg</td></tr>)}</tbody></table>}</Card>
      </>}
      {can(role, 'warehouse:write') && <Card title="Add warehouse"><form onSubmit={submit} noValidate className="grid gap-3 md:grid-cols-4" aria-label="Add warehouse">
        <TextField label="Code" name="code" value={f.values.code!} onChange={(v) => f.set('code', v.toUpperCase())} error={f.errors.code} />
        <TextField label="Name" name="name" value={f.values.name!} onChange={(v) => f.set('name', v)} error={f.errors.name} />
        <TextField label="Address" name="address" value={f.values.address!} onChange={(v) => f.set('address', v)} error={f.errors.address} hint="Mock geocoder sets coordinates" />
        <div className="flex items-end gap-2"><SubmitButton busy={f.submitting}>Add</SubmitButton><FormError message={f.formError} /></div></form></Card>}
    </div>
  );
}
