'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormError } from '@/components/Form';
import { MapView } from '@/components/MapView';
import { useOrg } from '@/components/OrgContext';
import { Badge, Card, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { can, label, nextStatuses } from '@/lib/roles';
import type { Driver, Shipment, Vehicle } from '@/lib/types';

type Detail = Shipment & { stops: { seq: number; kind: string; address: string; lat: number; lng: number }[]; proof: { recipient_name: string; captured_at: string } | null };
interface Ev { event_id: string; from_status: string | null; to_status: string; occurred_at: string; received_at: string; applied: boolean; reason: string | null; source: string }

export default function ShipmentDetail() {
  const { orgId, role } = useOrg(); const { id } = useParams<{ id: string }>(); const qc = useQueryClient();
  const s = useQuery({ queryKey: ['shipment', orgId, id], queryFn: () => api<{ data: Detail }>(`orgs/${orgId}/shipments/${id}`).then((r) => r.data) });
  const ev = useQuery({ queryKey: ['shipment', orgId, id, 'events'], queryFn: () => api<{ data: Ev[] }>(`orgs/${orgId}/shipments/${id}/events`).then((r) => r.data) });
  const tr = useQuery({ queryKey: ['shipment', orgId, id, 'tracking'], queryFn: () => api<{ data: { position: { lat: number; lng: number; recordedAt: string } | null; eta: string | null } }>(`orgs/${orgId}/shipments/${id}/tracking`).then((r) => r.data) });
  const drivers = useQuery({ queryKey: ['drivers', orgId], enabled: can(role, 'shipment:assign'), queryFn: () => api<{ data: Driver[] }>(`orgs/${orgId}/fleet/drivers`).then((r) => r.data) });
  const vehicles = useQuery({ queryKey: ['vehicles', orgId], enabled: can(role, 'shipment:assign'), queryFn: () => api<{ data: Vehicle[] }>(`orgs/${orgId}/fleet/vehicles?limit=100`).then((r) => r.data) });
  const [driverId, setDriverId] = useState(''); const [recipient, setRecipient] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['shipment', orgId, id] }); void qc.invalidateQueries({ queryKey: ['shipments'] }); };
  const act = useMutation({ mutationFn: (p: { path: string; body?: unknown }) => api(`orgs/${orgId}/shipments/${id}/${p.path}`, { method: 'POST', body: p.body }), onSuccess: () => { setMsg(null); refresh(); }, onError: (e) => setMsg(errorMessage(e)) });
  if (s.isLoading) return <Loading />; if (s.isError) return <ErrorState error={s.error} onRetry={() => s.refetch()} />;
  const d = s.data!; const drv = drivers.data?.find((x) => x.id === driverId);
  const points = [...d.stops.map((x) => ({ id: String(x.seq), lat: x.lat, lng: x.lng, label: x.kind, kind: (x.kind === 'pickup' ? 'warehouse' : 'destination') as 'warehouse' | 'destination' })), ...(tr.data?.position ? [{ id: 'v', lat: tr.data.position.lat, lng: tr.data.position.lng, label: d.plate ?? 'vehicle', kind: 'vehicle' as const }] : [])];
  return (
    <div className="space-y-6">
      <PageHeader title={`Shipment ${d.reference}`} subtitle={d.dest_address} action={<StatusBadge status={d.status} delayed={d.is_delayed} />} />
      <FormError message={msg} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Details">
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Weight</dt><dd>{Number(d.weight_kg)} kg</dd>
            <dt className="text-slate-500">Deliver by</dt><dd>{d.window_end ? new Date(d.window_end).toLocaleString() : '—'}</dd>
            <dt className="text-slate-500">ETA</dt><dd>{d.eta ? new Date(d.eta).toLocaleString() : '—'} <span className="text-xs text-slate-500">(estimate)</span></dd>
            <dt className="text-slate-500">Driver / vehicle</dt><dd>{d.driver_id ? `${d.driver_name ?? 'assigned'} · ${d.plate ?? ''}` : 'Not assigned'}</dd>
            <dt className="text-slate-500">Label</dt><dd>{d.label_ref ? <Badge tone="amber">{d.label_ref} (mock)</Badge> : '—'}</dd>
            <dt className="text-slate-500">Proof of delivery</dt><dd>{d.proof ? `${d.proof.recipient_name}, ${new Date(d.proof.captured_at).toLocaleString()}` : '—'}</dd>
            {d.notes && <><dt className="text-slate-500">Notes</dt><dd>{d.notes}</dd></>}
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            {nextStatuses(role, d.status).map((st) => <button key={st} className={st === 'failed' || st === 'cancelled' ? 'btn-danger' : 'btn-outline'} disabled={act.isPending} onClick={() => act.mutate({ path: 'status', body: { status: st, eventId: `ui-${st}-${Date.now()}` } })}>Mark {label(st)}</button>)}
            {can(role, 'shipment:create') && !d.label_ref && !['delivered', 'returned', 'cancelled'].includes(d.status) && <button className="btn-outline" onClick={() => act.mutate({ path: 'label' })}>Create label (mock)</button>}
          </div>
          {can(role, 'shipment:assign') && ['created', 'assigned'].includes(d.status) && (
            <form className="mt-4 flex flex-wrap items-end gap-2" aria-label="Assign shipment" onSubmit={(e) => { e.preventDefault(); if (drv?.vehicle_id) act.mutate({ path: 'assign', body: { version: d.version, driverId: drv.id, vehicleId: drv.vehicle_id } }); }}>
              <label className="text-sm">Driver<select className="input ml-2" value={driverId} onChange={(e) => setDriverId(e.target.value)}><option value="">Choose…</option>{drivers.data?.filter((x) => x.vehicle_id).map((x) => <option key={x.id} value={x.id}>{x.name} · {x.plate}</option>)}</select></label>
              <button className="btn" disabled={!drv || act.isPending}>Assign</button>
              {vehicles.data && <span className="text-xs text-slate-500">Capacity is checked on the server.</span>}
            </form>)}
          {(can(role, 'pod') || role === 'dispatcher') && d.status === 'out_for_delivery' && (
            <form className="mt-4 flex flex-wrap items-end gap-2" aria-label="Proof of delivery" onSubmit={(e) => { e.preventDefault(); if (recipient.trim()) act.mutate({ path: 'proof', body: { recipientName: recipient.trim() } }); }}>
              <label className="text-sm">Recipient name<input className="input ml-2" value={recipient} onChange={(e) => setRecipient(e.target.value)} /></label>
              <button className="btn" disabled={!recipient.trim()}>Confirm delivery</button>
            </form>)}
        </Card>
        <Card title="Live tracking"><MapView points={points} height={260} />{!tr.data?.position && <p className="mt-2 text-xs text-slate-500">Position is shown only while the shipment is moving.</p>}</Card>
      </div>
      <Card title="Status history (every received event, including ignored ones)">
        {ev.isLoading ? <Loading /> : <table className="table"><thead><tr><th>Occurred</th><th>Change</th><th>Source</th><th>Result</th></tr></thead>
          <tbody>{ev.data?.map((e) => <tr key={e.event_id}><td>{new Date(e.occurred_at).toLocaleString()}</td><td>{e.from_status ? `${label(e.from_status)} → ` : ''}{label(e.to_status)}</td><td>{e.source}</td><td>{e.applied ? <Badge tone="green">applied</Badge> : <Badge tone="amber">ignored: {e.reason}</Badge>}</td></tr>)}</tbody></table>}
      </Card>
    </div>
  );
}
