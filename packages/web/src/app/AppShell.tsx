import { useEffect, type ReactNode } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { useIsDesktop } from '@/lib/use-media-query';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { useWriteLock, WriteLockProvider } from '@/lib/write-lock';
import { AddScreenGate } from '@/lib/write-lock-gate';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { ShortcutsDialog } from './ShortcutsDialog';
import { HelpPanel } from './HelpPanel';
import { useShell } from './shell-state';
import { RequireSession } from './RequireSession';
import { SuspendedGate } from './SuspendedGate';

/** Global navigation shortcuts (spec 9.1). Form-scoped ones are registered by the forms. */
export function useGlobalShortcuts() {
  const navigate = useNavigate();
  const { setNewMenuOpen, setShortcutsOpen } = useShell();
  const locked = useWriteLock();
  /** A shortcut to a new document does nothing for a view-only role. */
  const open = (
    to: '/invoices/new' | '/checks/new' | '/estimates/new' | '/expenses/new' | '/receive-payment',
  ) => {
    if (!locked) void navigate({ to });
  };
  useShortcutHandler('open-new-menu', () => setNewMenuOpen(true));
  useShortcutHandler('shortcuts', () => setShortcutsOpen(true));
  useShortcutHandler('new-invoice', () => open('/invoices/new'));
  useShortcutHandler('new-check', () => open('/checks/new'));
  useShortcutHandler('new-estimate', () => open('/estimates/new'));
  useShortcutHandler('new-expense', () => open('/expenses/new'));
  useShortcutHandler('receive-payment', () => open('/receive-payment'));
  useShortcutHandler('customers', () => void navigate({ to: '/customers' }));
  useShortcutHandler('vendors', () => void navigate({ to: '/$', params: { _splat: 'vendors' } }));
  useShortcutHandler(
    'chart-of-accounts',
    () => void navigate({ to: '/$', params: { _splat: 'chart-of-accounts' } }),
  );
  useShortcutHandler('all-lists', () => void navigate({ to: '/lists' }));
}

/**
 * The actions the role can't take on this screen, switched off. Only inside the layouts behind the account gate:
 * before a company is set up the engine answers a question about the role with 401, which ends the session.
 */
function ScreenWriteLock({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return <WriteLockProvider pathname={pathname}>{children}</WriteLockProvider>;
}

/** Authenticated layout: sidebar + top bar + routed page. */
export function AppShell() {
  return (
    <RequireSession>
      <SuspendedGate>
        <ScreenWriteLock>
          <Shell />
        </ScreenWriteLock>
      </SuspendedGate>
    </RequireSession>
  );
}

function Shell() {
  useGlobalShortcuts();
  const desktop = useIsDesktop();
  const { navOpen, setNavOpen } = useShell();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // The drawer closes on navigation, and when the window grows to a size that shows the rail.
  useEffect(() => setNavOpen(false), [pathname, desktop, setNavOpen]);
  return (
    <div className="flex h-full">
      {desktop ? (
        <Sidebar />
      ) : (
        <Dialog open={navOpen} onOpenChange={setNavOpen}>
          <SheetContent
            side="left"
            title="Menu"
            className="w-[min(300px,88vw)]"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              document.getElementById('open-menu-button')?.focus();
            }}
          >
            <Sidebar variant="drawer" />
          </SheetContent>
        </Dialog>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main id="main" className="min-h-0 flex-1 overflow-y-auto">
          <AddScreenGate>
            <Outlet />
          </AddScreenGate>
        </main>
      </div>
      <ShortcutsDialog />
      <HelpPanel />
    </div>
  );
}

/** Full-screen layout for transaction forms (they slide over the app in QBO). Shortcuts still work. */
export function FormLayout() {
  return (
    <RequireSession>
      <SuspendedGate>
        <ScreenWriteLock>
          <FormFrame />
        </ScreenWriteLock>
      </SuspendedGate>
    </RequireSession>
  );
}

function FormFrame() {
  useGlobalShortcuts();
  return (
    <div className="h-full">
      <AddScreenGate>
        <Outlet />
      </AddScreenGate>
      <ShortcutsDialog />
      <HelpPanel />
    </div>
  );
}
