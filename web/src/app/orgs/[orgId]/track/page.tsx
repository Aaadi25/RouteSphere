'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { MapView } from '@/components/MapView';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/States';
import { api } from '@/lib/api';
import type { Page, Shipment } from '@/lib/types';

interface Tracking { reference: string; status: string; eta: string | null; isDelayed: boolean; position: { lat: number; lng: number; recordedAt: string } | null }
/** Customer tracking page: only the customer's own shipments; coarse position while moving; never history. */
export default function TrackPage() {
  const { orgId } = useOrg(); const [sel, setSel] = useState('');
  const mine = useQuery({ queryKey: ['shipments', orgId, 'mine'], queryFn: () => api<Page<Shipment>>(`orgs/${orgId}/shipments?limit=50`).then((r) => r.data) });
  const id = sel || mine.data?.[0]?.id || '';
  const t = useQuery({ queryKey: ['shipment', orgId, id, 'tracking'], enabled: !!id, refetchInterval: 20_000, queryFn: () => api<{ data: Tracking }>(`orgs/${orgId}/shipments/${id}/tracking`).then((r) => r.data) });
  const s = mine.data?.find((x) => x.id === id);
  return (
    <div className="space-y-6">
      <PageHeader title="Track my shipment" />
      {mine.isLoading ? <Loading /> : mine.isError ? <ErrorState error={mine.error} /> : !mine.data!.length ? <Empty title="You have no shipments yet" /> : <>
        <label className="text-sm">Shipment<select className="input ml-2" value={id} onChange={(e) => setSel(e.target.value)}>{mine.data!.map((x) => <option key={x.id} value={x.id}>{x.reference}</option>)}</select></label>
        <Card title={t.data ? `Shipment ${t.data.reference}` : 'Shipment'} action={t.data && <StatusBadge status={t.data.status} delayed={t.data.isDelayed} />}>
          {t.isLoading ? <Loading /> : t.data && <>
            <p className="text-sm">Estimated arrival: <strong>{t.data.eta ? new Date(t.data.eta).toLocaleString() : 'not available yet'}</strong> <span className="text-xs text-slate-500">(estimate, not a guarantee)</span></p>
            <div className="mt-3"><MapView height={260} points={[...(s ? [{ id: 'd', lat: s.dest_lat, lng: s.dest_lng, label: 'You', kind: 'destination' as const }] : []), ...(t.data.position ? [{ id: 'v', lat: t.data.position.lat, lng: t.data.position.lng, label: 'Driver', kind: 'vehicle' as const }] : [])]} /></div>
            {!t.data.position && <p className="mt-2 text-xs text-slate-500">The driver position is visible only while your shipment is on the way.</p>}
          </>}
        </Card></>}
    </div>
  );
}
