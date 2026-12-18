'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { MapView } from '@/components/MapView';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Forbidden, Loading, PageHeader, StatCard, StatusBadge } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { can, label } from '@/lib/roles';
import type { Page, Position, Shipment, Vehicle } from '@/lib/types';

interface Board { byStatus: { status: string; n: number }[]; delayed: { id: string; reference: string; status: string; window_end: string }[]; fleet: { status: string; n: number }[]; failedJobs: number }

export default function Dispatch() {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const [view, setView] = useState<'list' | 'map'>('list'); const [msg, setMsg] = useState<string | null>(null);
  const allowed = can(role, 'shipment:assign');
  const board = useQuery({ queryKey: ['board', orgId], enabled: allowed, queryFn: () => api<{ data: Board }>(`orgs/${orgId}/dispatch/board`).then((r) => r.data), refetchInterval: 30_000 });
  const open = useQuery({ queryKey: ['shipments', orgId, 'open'], enabled: allowed, queryFn: () => api<Page<Shipment>>(`orgs/${orgId}/shipments?limit=100`).then((r) => r.data.filter((s) => !['delivered', 'returned', 'cancelled'].includes(s.status))) });
  const pos = useQuery({ queryKey: ['positions', orgId], enabled: allowed, queryFn: () => api<{ data: Position[] }>(`orgs/${orgId}/tracking/positions`).then((r) => r.data), refetchInterval: 15_000 });
  const vehicles = useQuery({ queryKey: ['vehicles', orgId], enabled: allowed, queryFn: () => api<{ data: Vehicle[] }>(`orgs/${orgId}/fleet/vehicles?limit=100`).then((r) => r.data) });
  const delays = useMutation({ mutationFn: () => api<{ data: { newlyDelayed: number } }>(`orgs/${orgId}/dispatch/detect-delays`, { method: 'POST' }), onSuccess: (r) => { setMsg(`${r.data.newlyDelayed} newly delayed shipment(s) flagged.`); void qc.invalidateQueries({ queryKey: ['board'] }); void qc.invalidateQueries({ queryKey: ['shipments'] }); }, onError: (e) => setMsg(errorMessage(e)) });
  const [veh, setVeh] = useState(''); const [picked, setPicked] = useState<string[]>([]);
  const plan = useMutation({ mutationFn: () => api<{ data: { total_km: string; stops: unknown[]; unassigned: unknown[] } }>(`orgs/${orgId}/dispatch/routes`, { method: 'POST', body: { vehicleId: veh, shipmentIds: picked, planDate: new Date().toISOString().slice(0, 10) } }),
    onSuccess: (r) => { setMsg(`Route planned: ${r.data.stops.length} stops, ${r.data.total_km} km, ${r.data.unassigned.length} unassigned.`); setPicked([]); void qc.invalidateQueries({ queryKey: ['shipments'] }); }, onError: (e) => setMsg(errorMessage(e)) });
  if (!allowed) return <Forbidden what="the dispatch board" />;
  const n = (st: string) => board.data?.byStatus.find((x) => x.status === st)?.n ?? 0;
  const points = [...(pos.data ?? []).map((p) => ({ id: p.vehicle_id, lat: p.lat, lng: p.lng, label: p.plate, kind: 'vehicle' as const })), ...(open.data ?? []).map((s) => ({ id: s.id, lat: s.dest_lat, lng: s.dest_lng, label: s.reference, kind: 'destination' as const }))];
  return (
    <div className="space-y-6">
      <PageHeader title="Dispatch board" subtitle="Assign, plan routes and watch delays" action={<button className="btn" onClick={() => delays.mutate()} disabled={delays.isPending}>Run delay check</button>} />
      {msg && <p role="status" className="rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-900">{msg}</p>}
      {board.isError ? <ErrorState error={board.error} onRetry={() => board.refetch()} /> :
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5"><StatCard title="Unassigned" value={n('created')} tone="slate" /><StatCard title="Assigned" value={n('assigned')} tone="violet" /><StatCard title="On the road" value={n('picked_up') + n('in_transit') + n('out_for_delivery')} tone="blue" /><StatCard title="Delayed" value={board.data?.delayed.length ?? 0} tone="rose" /><StatCard title="Failed jobs" value={board.data?.failedJobs ?? 0} tone="amber" hint="Notification queue" /></div>}
      <Card title="Open shipments" action={<div role="tablist" className="flex gap-1"><button role="tab" aria-selected={view === 'list'} className={view === 'list' ? 'btn' : 'btn-outline'} onClick={() => setView('list')}>List</button><button role="tab" aria-selected={view === 'map'} className={view === 'map' ? 'btn' : 'btn-outline'} onClick={() => setView('map')}>Map</button></div>}>
        {open.isLoading ? <Loading /> : view === 'map' ? <MapView points={points} /> : !open.data?.length ? <Empty title="No open shipments" /> :
          <table className="table"><thead><tr><th><span className="sr-only">Select for route</span></th><th>Reference</th><th>Status</th><th>Destination</th><th>Driver</th><th>Deliver by</th></tr></thead>
            <tbody>{open.data.map((s) => <tr key={s.id}><td>{['created', 'assigned'].includes(s.status) && <input type="checkbox" aria-label={`Add ${s.reference} to route`} checked={picked.includes(s.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />}</td><td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/shipments/${s.id}`}>{s.reference}</Link></td><td><StatusBadge status={s.status} delayed={s.is_delayed} /></td><td>{s.dest_address}</td><td>{s.driver_name ?? '—'}</td><td>{s.window_end ? new Date(s.window_end).toLocaleTimeString() : '—'}</td></tr>)}</tbody></table>}
        <form className="mt-4 flex flex-wrap items-end gap-2" aria-label="Plan route" onSubmit={(e) => { e.preventDefault(); if (veh && picked.length) plan.mutate(); }}>
          <label className="text-sm">Vehicle<select className="input ml-2" value={veh} onChange={(e) => setVeh(e.target.value)}><option value="">Choose…</option>{vehicles.data?.map((v) => <option key={v.id} value={v.id}>{v.plate} ({Number(v.capacity_kg)} kg)</option>)}</select></label>
          <button className="btn" disabled={!veh || !picked.length || plan.isPending}>Plan route for {picked.length} selected</button>
          <span className="text-xs text-slate-500">Computed by the Python route service (capacity + delivery windows).</span>
        </form>
      </Card>
      <Card title="Delayed shipments">{!board.data?.delayed.length ? <Empty title="Nothing delayed" /> : <ul className="divide-y divide-brand-100">{board.data.delayed.map((d) => <li key={d.id} className="flex justify-between py-2 text-sm"><Link className="text-brand-700 hover:underline" href={`/orgs/${orgId}/shipments/${d.id}`}>{d.reference}</Link><span>{label(d.status)} · due {new Date(d.window_end).toLocaleString()}</span></li>)}</ul>}</Card>
    </div>
  );
}
