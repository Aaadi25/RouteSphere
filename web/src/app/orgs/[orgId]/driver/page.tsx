'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { label, nextStatuses } from '@/lib/roles';
import type { Shipment } from '@/lib/types';

/** Driver task interface: my active deliveries in order, one-tap status updates (idempotent event ids), POD and a simulated GPS ping. */
export default function DriverPage() {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const [msg, setMsg] = useState<string | null>(null); const [recipient, setRecipient] = useState<Record<string, string>>({});
  const tasks = useQuery({ queryKey: ['shipments', orgId, 'my-tasks'], queryFn: () => api<{ data: Shipment[] }>(`orgs/${orgId}/shipments/my-tasks`).then((r) => r.data) });
  const done = () => { setMsg(null); void qc.invalidateQueries({ queryKey: ['shipments'] }); };
  const act = useMutation({ mutationFn: (p: { id: string; path: string; body?: unknown }) => api(`orgs/${orgId}/shipments/${p.id}/${p.path}`, { method: 'POST', body: p.body }), onSuccess: done, onError: (e) => setMsg(errorMessage(e)) });
  const ping = useMutation({
    mutationFn: async (s: Shipment) => {
      const v = s.vehicle_id; if (!v) throw new Error('No vehicle assigned');
      // Simulated GPS (synthetic): a point between the destination and a nearby offset. Real devices send their own eventId.
      const jitter = () => (Math.random() - 0.5) * 0.02;
      return api(`orgs/${orgId}/tracking/gps`, { method: 'POST', body: { events: [{ eventId: `web-${crypto.randomUUID()}`, vehicleId: v, lat: s.dest_lat + jitter(), lng: s.dest_lng + jitter(), speedKmh: 25, recordedAt: new Date().toISOString() }] } });
    }, onSuccess: () => { setMsg('Position sent (simulated GPS).'); done(); }, onError: (e) => setMsg(errorMessage(e)),
  });
  if (role !== 'driver') return <p className="text-sm">This page is for drivers. Dispatchers can use the dispatch board.</p>;
  return (
    <div className="space-y-6">
      <PageHeader title="My deliveries" subtitle="Ordered by delivery deadline" />
      {msg && <p role="status" className="rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-900">{msg}</p>}
      {tasks.isLoading ? <Loading /> : tasks.isError ? <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} /> : !tasks.data!.length ? <Empty title="No active deliveries" hint="New assignments appear here." /> :
        <ol className="space-y-4">{tasks.data!.map((s, i) => (
          <li key={s.id}><Card title={`${i + 1}. ${s.reference}`} action={<StatusBadge status={s.status} delayed={s.is_delayed} />}>
            <p className="text-sm">{s.dest_address} · {Number(s.weight_kg)} kg{s.window_end && <> · by {new Date(s.window_end).toLocaleTimeString()}</>}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {nextStatuses('driver', s.status).map((st) => <button key={st} className={st === 'failed' ? 'btn-danger' : 'btn'} disabled={act.isPending} onClick={() => act.mutate({ id: s.id, path: 'status', body: { status: st, eventId: `drv-${s.id}-${st}-${s.version}` } })}>{label(st)}</button>)}
              <button className="btn-outline" onClick={() => ping.mutate(s)} disabled={ping.isPending}>Send GPS ping</button>
              <Link className="btn-outline" href={`/orgs/${orgId}/shipments/${s.id}`}>Details</Link>
            </div>
            {s.status === 'out_for_delivery' && <form className="mt-3 flex flex-wrap gap-2" aria-label={`Proof of delivery for ${s.reference}`} onSubmit={(e) => { e.preventDefault(); const r = recipient[s.id]?.trim(); if (r) act.mutate({ id: s.id, path: 'proof', body: { recipientName: r } }); }}>
              <label className="sr-only" htmlFor={`r-${s.id}`}>Recipient name</label><input id={`r-${s.id}`} className="input" placeholder="Recipient name" value={recipient[s.id] ?? ''} onChange={(e) => setRecipient({ ...recipient, [s.id]: e.target.value })} />
              <button className="btn" disabled={!recipient[s.id]?.trim()}>Confirm delivery</button></form>}
          </Card></li>))}</ol>}
    </div>
  );
}
