import { Outlet, useNavigate } from '@tanstack/react-router';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { ShortcutsDialog } from './ShortcutsDialog';
import { HelpPanel } from './HelpPanel';
import { useShell } from './shell-state';

/** Global navigation shortcuts (spec 9.1). Form-scoped ones are registered by the forms. */
export function useGlobalShortcuts() {
  const navigate = useNavigate();
  const { setNewMenuOpen, setShortcutsOpen } = useShell();
  useShortcutHandler('open-new-menu', () => setNewMenuOpen(true));
  useShortcutHandler('shortcuts', () => setShortcutsOpen(true));
  useShortcutHandler('new-invoice', () => void navigate({ to: '/invoices/new' }));
  useShortcutHandler('new-check', () => void navigate({ to: '/new/$type', params: { type: 'check' } }));
  useShortcutHandler('new-estimate', () => void navigate({ to: '/new/$type', params: { type: 'estimate' } }));
  useShortcutHandler('new-expense', () => void navigate({ to: '/new/$type', params: { type: 'expense' } }));
  useShortcutHandler(
    'receive-payment',
    () => void navigate({ to: '/new/$type', params: { type: 'receive-payment' } }),
  );
  useShortcutHandler('customers', () => void navigate({ to: '/customers' }));
  useShortcutHandler('vendors', () => void navigate({ to: '/$', params: { _splat: 'vendors' } }));
  useShortcutHandler(
    'chart-of-accounts',
    () => void navigate({ to: '/$', params: { _splat: 'chart-of-accounts' } }),
  );
  useShortcutHandler('all-lists', () => void navigate({ to: '/$', params: { _splat: 'lists' } }));
}

/** Authenticated layout: sidebar + top bar + routed page. */
export function AppShell() {
  useGlobalShortcuts();
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main id="main" className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
      <ShortcutsDialog />
      <HelpPanel />
    </div>
  );
}

/** Full-screen layout for transaction forms (they slide over the app in QBO). Shortcuts still work. */
export function FormLayout() {
  useGlobalShortcuts();
  return (
    <div className="h-full">
      <Outlet />
      <ShortcutsDialog />
      <HelpPanel />
    </div>
  );
}
