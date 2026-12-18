'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, PageHeader, StatCard, StatusBadge } from '@/components/States';
import { api } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/roles';
import type { Page, Shipment } from '@/lib/types';

function useCount(orgId: string, qs: string) {
  return useQuery({ queryKey: ['shipments', 'count', orgId, qs], queryFn: () => api<Page<Shipment>>(`orgs/${orgId}/shipments?limit=1${qs}`).then((r) => r.meta.total) });
}
function Stats() {
  const { orgId } = useOrg();
  const all = useCount(orgId, ''); const moving = useCount(orgId, '&status=in_transit'); const delayed = useCount(orgId, '&delayed=true'); const delivered = useCount(orgId, '&status=delivered');
  if (all.isError) return <ErrorState error={all.error} onRetry={() => all.refetch()} />;
  return <div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><StatCard title="Shipments" value={all.data ?? '…'} /><StatCard title="In transit" value={moving.data ?? '…'} tone="blue" /><StatCard title="Delayed" value={delayed.data ?? '…'} tone="rose" /><StatCard title="Delivered" value={delivered.data ?? '…'} tone="violet" /></div>;
}
function Recent() {
  const { orgId } = useOrg();
  const q = useQuery({ queryKey: ['shipments', 'recent', orgId], queryFn: () => api<Page<Shipment>>(`orgs/${orgId}/shipments?limit=8`).then((r) => r.data) });
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data!.length) return <Empty title="No shipments visible to you yet" />;
  return <table className="table"><thead><tr><th>Reference</th><th>Status</th><th>Destination</th><th>ETA</th></tr></thead><tbody>{q.data!.map((s) => <tr key={s.id}><td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/shipments/${s.id}`}>{s.reference}</Link></td><td><StatusBadge status={s.status} delayed={s.is_delayed} /></td><td>{s.dest_address}</td><td>{s.eta ? new Date(s.eta).toLocaleTimeString() : '—'}</td></tr>)}</tbody></table>;
}
export default function OrgHome() {
  const { orgName, role, orgId } = useOrg();
  const legacy = role === 'project_manager' || role === 'member';
  return (
    <div className="space-y-6">
      <PageHeader title={orgName} subtitle={`Signed in as ${ROLE_LABEL[role]}`} />
      {legacy ? <Card title="Welcome"><p className="text-sm">This role comes from the base template. Ask an owner for a RouteSphere role (dispatcher, driver, warehouse operator, customer, fleet administrator).</p></Card> : <>
        {!['driver', 'customer'].includes(role) && <Stats />}
        {role === 'driver' && <Card title="Today"><Link className="btn" href={`/orgs/${orgId}/driver`}>Open my deliveries</Link></Card>}
        {role === 'customer' && <Card title="Your deliveries"><Link className="btn" href={`/orgs/${orgId}/track`}>Track my shipments</Link></Card>}
        <Card title="Recent shipments"><Recent /></Card>
      </>}
    </div>
  );
}
