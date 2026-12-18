import { Suspense } from 'react';
import { SignupForm } from '@/components/AuthForms';
export const metadata = { title: 'Sign up' };
export default function Page() {
  return <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-6"><div className="mb-6 rounded-t-xl bg-gradient-to-r from-brand-800 to-brand-600 px-6 py-5 text-white"><p className="text-sm uppercase tracking-wide text-brand-100">RouteSphere</p><p className="text-xs text-brand-100">Fleet, shipment and delivery tracking</p></div><h1 className="mb-6 text-2xl font-bold text-brand-900">Create your organization</h1><Suspense><SignupForm /></Suspense></main>;
}
