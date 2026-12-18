import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }), useSearchParams: () => new URLSearchParams('next=//evil.com'), usePathname: () => '/orgs/o1/shipments' }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));

import { ConflictDialog } from '@/components/ConflictDialog';
import { LoginForm } from '@/components/AuthForms';
import { RoleNav } from '@/components/RoleNav';
import { ShipmentForm } from '@/components/ShipmentForm';
import { MapView } from '@/components/MapView';
import { StatusBadge } from '@/components/States';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as apiMod from '@/lib/api';
import { can, navFor, nextStatuses } from '@/lib/roles';
import type { Task } from '@/lib/types';

const task: Task = { id: 't1', project_id: 'p1', title: 'Write docs', description: '', status: 'todo', priority: 'medium', assignee_id: 'u1', created_by: 'u1', due_date: null, version: 3, updated_at: '' };

describe('LoginForm', () => {
  beforeEach(() => { push.mockClear(); vi.restoreAllMocks(); });
  it('validates on the client before sending anything', async () => {
    const f = vi.spyOn(globalThis, 'fetch');
    render(<LoginForm />);
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    expect(await screen.findAllByText(/required|valid|at least/i)).not.toHaveLength(0);
    expect(f).not.toHaveBeenCalled();
  });
  it('logs in and ignores an open-redirect next param', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }));
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/password/i), 'CorrectHorse9!');
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/orgs'));
  });
  it('shows the server error message on bad credentials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }), { status: 401 }));
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/password/i), 'CorrectHorse9!');
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    expect(await screen.findByText(/invalid email or password/i)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('role based navigation', () => {
  const labels = (role: any) => { const { unmount } = render(<RoleNav orgId="o1" role={role} />); const l = screen.getAllByRole('link').map((a) => a.textContent); unmount(); return l; };
  it('owner sees invitations and audit', () => { const l = labels('owner'); expect(l).toContain('Invitations'); expect(l).toContain('Audit log'); });
  it('member sees neither analytics, invitations nor audit', () => { const l = labels('member'); for (const x of ['Analytics', 'Invitations', 'Audit log']) expect(l).not.toContain(x); });
  it('auditor sees audit but not notifications or invitations', () => { const l = labels('auditor'); expect(l).toContain('Audit log'); expect(l).not.toContain('Invitations'); expect(l).not.toContain('Notifications'); });
  it('marks the current page', () => { render(<RoleNav orgId="o1" role="owner" />); expect(screen.getByRole('link', { name: 'Shipments' })).toHaveAttribute('aria-current', 'page'); });
  it('permission matrix', () => { expect(can('auditor', 'task:create')).toBe(false); expect(can('member', 'project:write')).toBe(false); expect(can('owner', 'invite')).toBe(true); expect(navFor('member').length).toBeLessThan(navFor('owner').length); });
});

describe('ConflictDialog', () => {
  it('offers three explicit choices and closes on Escape', async () => {
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    render(<ConflictDialog mine={{ title: 'Mine' }} theirs={{ ...task, title: 'Theirs' }} onKeepTheirs={a} onApplyMine={b} onClose={c} />);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument(); expect(screen.getByText('Mine')).toBeInTheDocument(); expect(screen.getByText('Theirs')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /use the current/i })); expect(a).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /apply my/i })); expect(b).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' }); expect(c).toHaveBeenCalled();
  });
});

describe('RouteSphere UI', () => {
  beforeEach(() => { vi.restoreAllMocks(); });
  it('role navigation per logistics role', () => {
    const l = (r: any) => navFor(r).map((n) => n.label);
    expect(l('driver')).toContain('My deliveries'); expect(l('driver')).not.toContain('Dispatch board'); expect(l('driver')).not.toContain('Fleet');
    expect(l('customer')).toContain('Track my shipment'); expect(l('customer')).not.toContain('Analytics'); expect(l('customer')).not.toContain('Audit log');
    expect(l('dispatcher')).toContain('Dispatch board'); expect(l('fleet_admin')).toContain('Fleet');
  });
  it('only offers status moves the state machine and the role allow', () => {
    expect(nextStatuses('driver', 'assigned')).toEqual(['picked_up']);
    expect(nextStatuses('driver', 'out_for_delivery')).toEqual(['failed']);            // delivered needs proof-of-delivery form
    expect(nextStatuses('customer', 'in_transit')).toEqual([]);
    expect(nextStatuses('dispatcher', 'delivered')).toEqual([]);
    expect(can('customer', 'shipment:create')).toBe(false); expect(can('driver', 'pod')).toBe(true);
  });
  it('shipment form validates before sending and shows field errors', async () => {
    const spy = vi.spyOn(apiMod, 'api').mockResolvedValue({ data: [{ id: '00000000-0000-4000-8000-000000000001', code: 'WH', name: 'Hub' }] } as any);
    render(<QueryClientProvider client={new QueryClient()}><ShipmentForm orgId="o1" onCreated={() => {}} /></QueryClientProvider>);
    await userEvent.type(screen.getByLabelText('Reference'), 'bad ref!'); await userEvent.type(screen.getByLabelText('Weight (kg)'), '-5');
    await userEvent.click(screen.getByRole('button', { name: /create shipment/i }));
    expect(await screen.findByText(/Reference: 3-24/)).toBeInTheDocument(); expect(screen.getByText(/Choose a warehouse/)).toBeInTheDocument(); expect(screen.getByText(/Weight must be/)).toBeInTheDocument();
    expect(spy.mock.calls.every((c) => !(c[1] as any)?.method)).toBe(true);             // nothing was POSTed
  });
  it('status badge flags delayed shipments; map renders points or an empty state', () => {
    render(<StatusBadge status="in_transit" delayed />); expect(screen.getByText('in transit')).toBeInTheDocument(); expect(screen.getByText('delayed')).toBeInTheDocument();
    const { unmount } = render(<MapView points={[{ id: 'v', lat: 18.5, lng: 73.8, label: 'MH12', kind: 'vehicle' }, { id: 'd', lat: 18.6, lng: 73.9, label: 'RS-1', kind: 'destination' }]} />);
    expect(screen.getByRole('img', { name: /2 points/ })).toBeInTheDocument(); unmount();
    render(<MapView points={[]} />); expect(screen.getByText(/No positions/)).toBeInTheDocument();
  });
});

describe('api client', () => {
  it('parses structured errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'No', requestId: 'r1' } }), { status: 403 }));
    await expect(apiMod.api('x')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', requestId: 'r1' });
  });
  it('turns a network failure into a friendly error', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fail'));
    await expect(apiMod.api('x')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
  it('redirects to login on 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'x' } }), { status: 401 }));
    const assign = vi.fn(); const loc = window.location; Object.defineProperty(window, 'location', { value: { ...loc, pathname: '/orgs/o1', assign }, writable: true });
    await expect(apiMod.api('x')).rejects.toBeInstanceOf(apiMod.ApiError);
    expect(assign).toHaveBeenCalledWith('/login?next=%2Forgs%2Fo1');
    Object.defineProperty(window, 'location', { value: loc, writable: true });
  });
});
