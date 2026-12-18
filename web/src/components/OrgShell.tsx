'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/roles';
import type { Me } from '@/lib/types';
import { OrgContext } from './OrgContext';
import { RoleNav } from './RoleNav';
import { ErrorState, Loading } from './States';
import { useLiveEvents } from './useLiveEvents';

export function OrgShell({ children }: { children: ReactNode }) {
  const { orgId } = useParams<{ orgId: string }>();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ data: Me }>('auth/me').then((r) => r.data) });
  const qc = useQueryClient(); const router = useRouter(); const [open, setOpen] = useState(false);
  useLiveEvents(orgId, (type) => {
    if (type.startsWith('shipment')) { void qc.invalidateQueries({ queryKey: ['shipments'] }); void qc.invalidateQueries({ queryKey: ['shipment'] }); void qc.invalidateQueries({ queryKey: ['board'] }); }
    if (type === 'positions.updated') void qc.invalidateQueries({ queryKey: ['positions'] });
    if (type === 'notification.created') void qc.invalidateQueries({ queryKey: ['notifications'] });
  });
  if (me.isLoading) return <Loading label="Loading your workspace…" />;
  if (me.isError) return <div className="p-6"><ErrorState error={me.error} onRetry={() => me.refetch()} /></div>;
  const m = me.data!.memberships.find((x) => x.org_id === orgId);
  if (!m) return <div className="mx-auto max-w-md p-8 text-center"><h1 className="text-xl font-semibold">Organization not found</h1><p className="mt-2 text-sm text-slate-600">You are not a member of this organization.</p><Link className="mt-4 inline-block text-brand-700 underline" href="/orgs">Choose another organization</Link></div>;
  const signOut = async () => { await fetch('/api/auth/logout', { method: 'POST' }); qc.clear(); router.push('/login'); };
  return (
    <OrgContext.Provider value={{ orgId, orgName: m.name, role: m.role, userId: me.data!.user.id }}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-white focus:p-2">Skip to content</a>
      <div className="min-h-screen md:flex">
        <header className="flex items-center justify-between bg-brand-800 px-4 py-3 text-white md:hidden">
          <span className="font-semibold">RouteSphere</span>
          <button aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen((o) => !o)} className="rounded border border-brand-300 px-3 py-1 text-sm">Menu</button>
        </header>
        <aside id="sidebar" className={`${open ? 'block' : 'hidden'} w-full bg-brand-800 p-4 text-brand-50 md:block md:min-h-screen md:w-64 md:shrink-0`}>
          <div className="mb-6 hidden md:block"><p className="text-lg font-bold tracking-wide text-white">RouteSphere</p><p className="text-xs text-brand-200">Fleet · Dispatch · Tracking</p></div>
          <div className="mb-4 rounded-md bg-brand-900/40 p-3"><p className="truncate font-semibold text-white">{m.name}</p><span className="mt-1 inline-block rounded-full bg-brand-400 px-2 py-0.5 text-xs font-medium text-brand-900">{ROLE_LABEL[m.role]}</span></div>
          <RoleNav orgId={orgId} role={m.role} onNavigate={() => setOpen(false)} />
          <div className="mt-6 space-y-2 border-t border-brand-700 pt-4 text-sm">
            <p className="truncate text-brand-200" title={me.data!.user.email}>{me.data!.user.name}</p>
            {me.data!.memberships.length > 1 && <Link href="/orgs" className="block text-brand-100 hover:underline">Switch organization</Link>}
            {me.data!.isPlatformAdmin && <Link href="/admin" className="block text-brand-100 hover:underline">Platform admin</Link>}
            <button onClick={signOut} className="text-brand-100 hover:underline">Sign out</button>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="hidden items-center justify-between bg-brand-600 px-8 py-3 text-white md:flex"><span className="font-medium">{m.name}</span><span className="text-sm text-brand-50">Signed in as {me.data!.user.name} · {ROLE_LABEL[m.role]}</span></div>
          <main id="main" className="flex-1 bg-brand-50 p-4 md:p-8" tabIndex={-1}>{children}</main>
        </div>
      </div>
    </OrgContext.Provider>
  );
}
