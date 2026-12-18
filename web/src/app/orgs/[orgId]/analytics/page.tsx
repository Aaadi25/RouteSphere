'use client';
import { useQuery } from '@tanstack/react-query';
import { useOrg } from '@/components/OrgContext';
import { Badge, Card, Empty, ErrorState, Forbidden, Loading, PageHeader, StatCard } from '@/components/States';
import { api } from '@/lib/api';

interface Report { vehicles: { vehicle_id: string; plate: string; status: string; last_seen: string | null; stale?: boolean; events_24h?: number; late_ratio?: number; suspect?: number }[]; summary?: { vehicles: number; stale: number; reporting: number } }
export default function Analytics() {
  const { orgId, role } = useOrg(); const allowed = ['owner', 'dispatcher', 'fleet_admin', 'auditor'].includes(role);
  const r = useQuery({ queryKey: ['fleet-report', orgId], enabled: allowed, queryFn: () => api<{ data: Report; meta: { source: string; note?: string } }>(`orgs/${orgId}/dispatch/fleet-report`) });
  if (!allowed) return <Forbidden what="analytics" />;
  return (
    <div className="space-y-6">
      <PageHeader title="Fleet analytics" subtitle="Aggregated by the Python tracking service" action={r.data && <Badge tone={r.data.meta.source === 'tracking-service' ? 'green' : 'amber'}>{r.data.meta.source}</Badge>} />
      {r.isLoading ? <Loading /> : r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : <>
        {r.data!.meta.note && <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{r.data!.meta.note}</p>}
        {r.data!.data.summary && <div className="grid grid-cols-3 gap-4"><StatCard title="Vehicles" value={r.data!.data.summary.vehicles} /><StatCard title="Reporting" value={r.data!.data.summary.reporting} tone="blue" /><StatCard title="Stale (>15 min)" value={r.data!.data.summary.stale} tone="rose" /></div>}
        <Card title="Per vehicle (last 24h)">{!r.data!.data.vehicles.length ? <Empty title="No vehicles" /> : <table className="table"><thead><tr><th>Plate</th><th>Status</th><th>Last seen</th><th>GPS events</th><th>Late ratio</th><th>Suspect</th></tr></thead>
          <tbody>{r.data!.data.vehicles.map((v) => <tr key={v.vehicle_id}><td>{v.plate}</td><td>{v.status}</td><td>{v.last_seen ? new Date(v.last_seen).toLocaleString() : 'never'}{v.stale && <> <Badge tone="red">stale</Badge></>}</td><td>{v.events_24h ?? '—'}</td><td>{v.late_ratio !== undefined ? `${Math.round(v.late_ratio * 100)}%` : '—'}</td><td>{v.suspect ?? '—'}</td></tr>)}</tbody></table>}</Card></>}
    </div>
  );
}
