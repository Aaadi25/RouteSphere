'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { navFor, type Role } from '@/lib/roles';

export function RoleNav({ orgId, role, onNavigate }: { orgId: string; role: Role; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="space-y-1">
        {navFor(role).map((n) => {
          const href = `/orgs/${orgId}${n.href}`;
          const active = n.href === '' ? pathname === href : pathname.startsWith(href);
          return <li key={n.href}><Link href={href} onClick={onNavigate} aria-current={active ? 'page' : undefined} className={`block rounded-md px-3 py-2 text-sm ${active ? 'bg-brand-500 font-semibold text-white' : 'text-brand-50 hover:bg-brand-700'}`}>{n.label}</Link></li>;
        })}
      </ul>
    </nav>
  );
}
