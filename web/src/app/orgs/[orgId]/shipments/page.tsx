'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useOrg } from '@/components/OrgContext';
import { ShipmentForm } from '@/components/ShipmentForm';
import { Card, Empty, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/States';
import { api } from '@/lib/api';
import { can, label, SHIPMENT_STATUSES } from '@/lib/roles';
import type { Page, Shipment } from '@/lib/types';

export default function ShipmentsPage() {
  const { orgId, role } = useOrg(); const qc = useQueryClient();
  const [status, setStatus] = useState(''); const [delayed, setDelayed] = useState(false); const [q, setQ] = useState(''); const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), limit: '20', ...(status && { status }), ...(delayed && { delayed: 'true' }), ...(q && { q }) }).toString();
  const list = useQuery({ queryKey: ['shipments', orgId, qs], queryFn: () => api<Page<Shipment>>(`orgs/${orgId}/shipments?${qs}`) });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.meta.total / 20)) : 1;
  return (
    <div className="space-y-6">
      <PageHeader title="Shipments" subtitle={role === 'driver' ? 'Only shipments assigned to you' : role === 'customer' ? 'Only your shipments' : 'All shipments in this organization'} />
      {can(role, 'shipment:create') && <Card title="New shipment"><ShipmentForm orgId={orgId} onCreated={() => void qc.invalidateQueries({ queryKey: ['shipments'] })} /></Card>}
      <Card title="Shipment list" action={<span className="text-sm text-slate-600">{list.data?.meta.total ?? 0} total</span>}>
        <div className="mb-3 flex flex-wrap gap-2" role="search">
          <label className="sr-only" htmlFor="sq">Search reference</label><input id="sq" className="input" placeholder="Search reference" value={q} onChange={(e) => { setQ(e.target.value.toUpperCase()); setPage(1); }} />
          <label className="sr-only" htmlFor="ss">Status</label><select id="ss" className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{SHIPMENT_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={delayed} onChange={(e) => { setDelayed(e.target.checked); setPage(1); }} /> Delayed only</label>
        </div>
        {list.isLoading ? <Loading /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data!.data.length ? <Empty title="No shipments match" /> :
          <div className="overflow-x-auto"><table className="table"><thead><tr><th>Reference</th><th>Status</th><th>Destination</th><th>Weight</th><th>Driver / vehicle</th><th>Deliver by</th></tr></thead>
            <tbody>{list.data!.data.map((s) => <tr key={s.id}><td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/shipments/${s.id}`}>{s.reference}</Link></td><td><StatusBadge status={s.status} delayed={s.is_delayed} /></td><td>{s.dest_address}</td><td>{Number(s.weight_kg)} kg</td><td>{s.driver_name ? `${s.driver_name} · ${s.plate}` : '—'}</td><td>{s.window_end ? new Date(s.window_end).toLocaleString() : '—'}</td></tr>)}</tbody></table></div>}
        <nav aria-label="Pagination" className="mt-3 flex items-center gap-2 text-sm"><button className="btn-outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button className="btn-outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></nav>
      </Card>
    </div>
  );
}
