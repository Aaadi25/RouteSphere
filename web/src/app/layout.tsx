import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import './globals.css';

export const metadata: Metadata = { title: { default: 'RouteSphere', template: '%s · RouteSphere' }, description: 'Fleet, shipment, dispatch and real-time delivery tracking.' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className="bg-brand-50 font-sans text-slate-900 antialiased"><Providers>{children}</Providers></body></html>;
}
