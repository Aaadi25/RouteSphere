import type { ReactNode } from 'react';
import { errorMessage } from '@/lib/api';

export const Loading = ({ label = 'Loading…' }: { label?: string }) => <p role="status" className="py-8 text-center text-sm text-slate-500">{label}</p>;
export const Empty = ({ title, hint }: { title: string; hint?: string }) => <div className="rounded-lg border border-dashed border-brand-300 bg-white py-10 text-center"><p className="font-medium text-slate-700">{title}</p>{hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}</div>;
export const ErrorState = ({ error, onRetry }: { error: unknown; onRetry?: () => void }) => (
  <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
    <p>{errorMessage(error)}</p>{onRetry && <button onClick={onRetry} className="mt-2 rounded border border-red-300 px-2 py-1 text-red-800 hover:bg-red-100">Try again</button>}
  </div>
);
export const Forbidden = ({ what = 'this page' }: { what?: string }) => <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-amber-900"><h2 className="font-semibold">Not available for your role</h2><p className="mt-1 text-sm">Your role does not have access to {what}.</p></div>;
export const Card = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <section className="overflow-hidden rounded-lg border border-brand-100 bg-white shadow-sm"><div className="flex items-center justify-between border-b border-brand-100 bg-brand-50 px-4 py-2"><h2 className="font-semibold text-brand-900">{title}</h2>{action}</div><div className="p-4">{children}</div></section>;
const STAT_TONE = { teal: 'from-brand-600 to-brand-500', blue: 'from-sky-600 to-sky-500', amber: 'from-amber-500 to-amber-400', rose: 'from-rose-600 to-rose-500', violet: 'from-violet-600 to-violet-500', slate: 'from-slate-600 to-slate-500' } as const;
export const StatCard = ({ title, value, tone = 'teal', hint }: { title: string; value: number | string; tone?: keyof typeof STAT_TONE; hint?: string }) => (
  <div className={`rounded-lg bg-gradient-to-br ${STAT_TONE[tone]} p-4 text-white shadow-sm`}><p className="text-sm text-white/85">{title}</p><p className="mt-1 text-3xl font-bold">{value}</p>{hint && <p className="mt-1 text-xs text-white/80">{hint}</p>}</div>
);
const STATUS_TONE: Record<string, 'slate' | 'green' | 'amber' | 'red' | 'indigo' | 'teal' | 'blue'> = { created: 'slate', assigned: 'indigo', picked_up: 'blue', in_transit: 'teal', out_for_delivery: 'amber', delivered: 'green', failed: 'red', returned: 'red', cancelled: 'slate', active: 'green', maintenance: 'amber', retired: 'slate', scheduled: 'amber', done: 'green' };
export const StatusBadge = ({ status, delayed }: { status: string; delayed?: boolean }) => <span className="inline-flex gap-1"><Badge tone={STATUS_TONE[status] ?? 'slate'}>{status.replace(/_/g, ' ')}</Badge>{delayed && <Badge tone="red">delayed</Badge>}</span>;
export const PageHeader = ({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) => <header className="flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-2xl font-bold text-brand-900">{title}</h1>{subtitle && <p className="text-sm text-slate-600">{subtitle}</p>}</div>{action}</header>;
export const Badge = ({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'green' | 'amber' | 'red' | 'indigo' | 'teal' | 'blue' }) => {
  const t = { slate: 'bg-slate-100 text-slate-700', green: 'bg-green-100 text-green-800', amber: 'bg-amber-100 text-amber-800', red: 'bg-red-100 text-red-800', indigo: 'bg-indigo-100 text-indigo-800', teal: 'bg-brand-100 text-brand-800', blue: 'bg-sky-100 text-sky-800' }[tone];
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${t}`}>{children}</span>;
};
