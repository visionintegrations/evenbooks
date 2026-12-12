import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { getSession } from '@/lib/auth/session';
import { safeRedirect } from '@/lib/safe-redirect';
import { ShellStateProvider } from '@/app/shell-state';
import { AppShell, FormLayout } from '@/app/AppShell';
import { LoginPage } from '@/features/auth/LoginPage';
import { PlaceholderPage } from '@/features/placeholder/PlaceholderPage';

// Screens are code-split per route; the shell, login and placeholder load eagerly.
const rootRoute = createRootRoute({
  component: () => (
    <ShellStateProvider>
      <Outlet />
    </ShellStateProvider>
  ),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (s: Record<string, unknown>): { redirect?: string } =>
    typeof s.redirect === 'string' ? { redirect: safeRedirect(s.redirect) } : {},
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/dashboard' });
  },
  component: LoginPage,
});

/** Route guard: every app route needs a session. */
const requireSession = ({ location }: { location: { href: string } }) => {
  if (!getSession()) {
    throw redirect({ to: '/login', search: { redirect: location.href } });
  }
};

const appLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: requireSession,
  component: AppShell,
});

const formLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'form',
  beforeLoad: requireSession,
  component: FormLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/dashboard' });
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/dashboard',
  component: lazyRouteComponent(() => import('@/features/dashboard/DashboardPage'), 'DashboardPage'),
});
const customersRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/customers',
  component: lazyRouteComponent(() => import('@/features/customers/CustomersPage'), 'CustomersPage'),
});
const bankingRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/banking',
  component: lazyRouteComponent(
    () => import('@/features/banking/BankTransactionsPage'),
    'BankTransactionsPage',
  ),
});
const reportsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports',
  component: lazyRouteComponent(() => import('@/features/reports/ReportsCentrePage'), 'ReportsCentrePage'),
});
const pnlRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/profit-and-loss',
  component: lazyRouteComponent(() => import('@/features/reports/ProfitAndLossPage'), 'ProfitAndLossPage'),
});
const newTypeRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/new/$type',
  component: function NewType() {
    const { type } = newTypeRoute.useParams();
    return <PlaceholderPage path={`/new/${type}`} />;
  },
});
const splatRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '$',
  component: function Splat() {
    const { _splat } = splatRoute.useParams();
    return <PlaceholderPage path={`/${_splat ?? ''}`} />;
  },
});

const invoiceNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/invoices/new',
  component: lazyRouteComponent(() => import('@/features/invoices/InvoiceFormPage'), 'InvoiceFormPage'),
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  appLayout.addChildren([
    indexRoute,
    dashboardRoute,
    customersRoute,
    bankingRoute,
    reportsRoute,
    pnlRoute,
    newTypeRoute,
    splatRoute,
  ]),
  formLayout.addChildren([invoiceNewRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
