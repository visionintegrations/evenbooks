import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  useRouterState,
  redirect,
  useRouter,
} from '@tanstack/react-router';
import { WriteLockProvider } from '@/lib/write-lock';
import { getSession, sameUser, useSession } from '@/lib/auth/session';
import { accountStatus, requireReadyAccount } from '@/lib/auth/account-gate';
import { safeGoogleErrorCode } from '@/lib/auth/google';
import { safeRedirect } from '@/lib/safe-redirect';
import { ShellStateProvider } from '@/app/shell-state';
import { AppShell, FormLayout } from '@/app/AppShell';
import { RequireSession } from '@/app/RequireSession';
import { SettingsChrome } from '@/features/settings/SettingsChrome';
import { trackReturnLocation } from '@/features/settings/settings-exit';
import { LoginPage } from '@/features/auth/LoginPage';
import { PlaceholderPage } from '@/features/placeholder/PlaceholderPage';
import { parseReportSearch, type ReportSearch } from '@/features/reports/viewer-search';
import { parseScheduleSearch, type ScheduleSearch } from '@/features/report-schedules/logic';
import { timesheetSearch } from '@/features/time/timesheet-grid';
import { isInvoiceSegment, type InvoiceSegment } from '@/features/invoices/invoice-segments';

/** The layouts whose screens need a session. */
const SIGNED_IN_LAYOUTS = new Set<string>(['/app', '/form', '/onboarding']);

/**
 * Switching company (M8 P9b) remounts every screen, so nothing keeps showing the previous company's data while
 * the cleared query cache refetches. A token swap in the same company (password change) does not remount.
 * Someone else signing in (in another tab) also remounts, and a signed-in screen moves to Home: its address belongs
 * to the previous person.
 */
function CompanyScope({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const last = useRef(session);
  useEffect(() => {
    const previous = last.current;
    last.current = session;
    if (!previous || !session || sameUser(previous, session)) return;
    if (!router.state.matches.some((m) => SIGNED_IN_LAYOUTS.has(m.routeId))) return;
    void router.navigate({ to: '/dashboard', replace: true, ignoreBlocker: true });
  }, [session, router]);
  const key = session ? `${session.organizationId}:${session.userId ?? session.email}` : '';
  return <Fragment key={key}>{children}</Fragment>;
}

// Screens are code-split per route; the shell, login and placeholder load eagerly.
const rootRoute = createRootRoute({
  component: () => (
    <ShellStateProvider>
      <CompanyScope>
        <ScreenWriteLock />
      </CompanyScope>
    </ShellStateProvider>
  ),
});

/** The pages, with the actions the role can't take on this one switched off. */
function ScreenWriteLock() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <WriteLockProvider pathname={pathname}>
      <Outlet />
    </WriteLockProvider>
  );
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (s: Record<string, unknown>): { redirect?: string; error?: string } => ({
    ...(typeof s.redirect === 'string' ? { redirect: safeRedirect(s.redirect) } : {}),
    // G37: why a Google sign-in came back here; only a short code, shown as fixed text.
    ...(safeGoogleErrorCode(s.error) ? { error: safeGoogleErrorCode(s.error) } : {}),
  }),
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/dashboard' });
  },
  component: LoginPage,
});

/** G37: the engine's Google sign-in lands here with a session or a second-step challenge in the URL fragment. */
const googleCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/google/callback',
  component: lazyRouteComponent(() => import('@/features/auth/GoogleCallbackPage'), 'GoogleCallbackPage'),
});

/** M8b second sign-in step: a code (or recovery code), or the required two-step setup. */
const redirectSearch = (s: Record<string, unknown>): { redirect?: string } =>
  typeof s.redirect === 'string' ? { redirect: safeRedirect(s.redirect) } : {};
const loginVerifyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/verify',
  validateSearch: redirectSearch,
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/dashboard' });
  },
  component: lazyRouteComponent(() => import('@/features/auth/TwoStepSigninPages'), 'VerifyPage'),
});
const loginSetupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/setup',
  validateSearch: redirectSearch,
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/dashboard' });
  },
  component: lazyRouteComponent(() => import('@/features/auth/TwoStepSigninPages'), 'SetupPage'),
});

/** Route guard: every app route needs a session. */
const requireSession = ({ location }: { location: { href: string } }) => {
  if (!getSession()) {
    throw redirect({ to: '/login', search: { redirect: location.href } });
  }
};

/**
 * App and form routes also need a ready account (M8 P1): email confirmed and company built. Otherwise the gate
 * sends the user to /verify-email or /setup before any tenant call can answer 401.
 */
const requireReadySession = async (ctx: { location: { href: string } }) => {
  requireSession(ctx);
  await requireReadyAccount(ctx.location.href);
};

const appLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: requireReadySession,
  component: AppShell,
});

/** Every settings page shares one way out (Close, Done, unsaved-changes warning). */
const settingsLayout = createRoute({
  getParentRoute: () => appLayout,
  id: 'settings-layout',
  component: SettingsChrome,
});

const formLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'form',
  beforeLoad: requireReadySession,
  component: FormLayout,
});

// M8 P1 "Get in" (design/m8-p1-get-in.md): public pages under the paths the engine already mails.
const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signup',
  beforeLoad: () => {
    if (getSession()) throw redirect({ to: '/dashboard' });
  },
  component: lazyRouteComponent(() => import('@/features/onboarding/SignupPage'), 'SignupPage'),
});
const forgotPasswordComponent = lazyRouteComponent(
  () => import('@/features/onboarding/ForgotPasswordPage'),
  'ForgotPasswordPage',
);
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: forgotPasswordComponent,
});
const sendResetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/send_reset_password',
  component: forgotPasswordComponent,
});
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/reset_password/$token',
  component: lazyRouteComponent(() => import('@/features/onboarding/ResetPasswordPage'), 'ResetPasswordPage'),
});
const acceptInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/invite/$token/accept',
  component: lazyRouteComponent(() => import('@/features/onboarding/AcceptInvitePage'), 'AcceptInvitePage'),
});
const confirmEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/email_confirmation',
  component: lazyRouteComponent(() => import('@/features/onboarding/ConfirmEmailPage'), 'ConfirmEmailPage'),
});

/** Signed-in onboarding pages: send the user on when the gate already passes (or to the other step). */
const onboardingStep = (here: 'verify-email' | 'setup') => async (ctx: { location: { href: string } }) => {
  requireSession(ctx);
  let status: Awaited<ReturnType<typeof accountStatus>>;
  try {
    status = await accountStatus();
  } catch {
    if (!getSession()) throw redirect({ to: '/login' });
    return;
  }
  if (status === here) return;
  throw redirect({ to: status === 'ready' ? '/dashboard' : `/${status}` });
};

/** Like the app layouts, these pages close when the session ends. */
const onboardingLayout = createRoute({
  getParentRoute: () => rootRoute,
  id: 'onboarding',
  component: () => (
    <RequireSession>
      <Outlet />
    </RequireSession>
  ),
});
const verifyEmailRoute = createRoute({
  getParentRoute: () => onboardingLayout,
  path: '/verify-email',
  beforeLoad: onboardingStep('verify-email'),
  component: lazyRouteComponent(() => import('@/features/onboarding/VerifyEmailPage'), 'VerifyEmailPage'),
});
const setupRoute = createRoute({
  getParentRoute: () => onboardingLayout,
  path: '/setup',
  beforeLoad: onboardingStep('setup'),
  component: lazyRouteComponent(() => import('@/features/onboarding/SetupCompanyPage'), 'SetupCompanyPage'),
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
  // ?new=1 opens the New customer form ("+ New" → Add customer).
  validateSearch: (s: Record<string, unknown>): { new?: '1' } =>
    s.new === '1' || s.new === 1 ? { new: '1' } : {},
  component: lazyRouteComponent(() => import('@/features/customers/CustomersPage'), 'CustomersPage'),
});
const customerDetailRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/customers/$id',
  component: lazyRouteComponent(
    () => import('@/features/customers/CustomerDetailPage'),
    'CustomerDetailPage',
  ),
});
const invoicesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/invoices',
  // M8 P9a: Sales Overview opens the list with a money-bar segment selected.
  validateSearch: (s: Record<string, unknown>): { segment?: InvoiceSegment } =>
    isInvoiceSegment(s.segment) ? { segment: s.segment } : {},
  component: lazyRouteComponent(() => import('@/features/invoices/InvoicesPage'), 'InvoicesRoute'),
});
const expensesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/expenses',
  component: lazyRouteComponent(() => import('@/features/expenses/ExpensesPage'), 'ExpensesPage'),
});
const billsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/bills',
  component: lazyRouteComponent(() => import('@/features/bills/BillsPage'), 'BillsPage'),
});
const purchaseOrdersRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/purchase-orders',
  component: lazyRouteComponent(
    () => import('@/features/purchase-orders/PurchaseOrdersPage'),
    'PurchaseOrdersPage',
  ),
});
const journalsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/journal-entries',
  component: lazyRouteComponent(() => import('@/features/journal/JournalEntriesPage'), 'JournalEntriesPage'),
});
const chartOfAccountsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/chart-of-accounts',
  component: lazyRouteComponent(
    () => import('@/features/accounts/ChartOfAccountsPage'),
    'ChartOfAccountsPage',
  ),
});
// M8 P7: account register (account history) and Gear > Attachments.
const registerRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/register/$accountId',
  component: lazyRouteComponent(() => import('@/features/register/RegisterPage'), 'RegisterPage'),
});
const attachmentsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/attachments',
  component: lazyRouteComponent(() => import('@/features/attachments/AttachmentsPage'), 'AttachmentsPage'),
});
/** Gear → Switch company (M8 P9b, G24). */
const switchCompanyRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/switch-company',
  component: lazyRouteComponent(() => import('@/features/companies/SwitchCompanyPage'), 'SwitchCompanyPage'),
});
/** Add a company (design/m8-create-company.md): full page, no sidebar. */
const newCompanyRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/companies/new',
  component: lazyRouteComponent(() => import('@/features/companies/CreateCompanyPage'), 'CreateCompanyPage'),
});
const depositsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/deposits',
  component: lazyRouteComponent(
    () => import('@/features/deposits/CustomerDepositsPage'),
    'CustomerDepositsPage',
  ),
});
const recurringRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/recurring',
  component: lazyRouteComponent(() => import('@/features/recurring/RecurringListPage'), 'RecurringListPage'),
});
// M7.4c budgets: the list and the grid (`?subdivision=` picks the "Show budget for" entry).
const budgetsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/budgets',
  component: lazyRouteComponent(() => import('@/features/budgets/BudgetsListPage'), 'BudgetsListPage'),
});
const budgetGridRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/budgets/$id',
  validateSearch: (s: Record<string, unknown>): { subdivision?: string } =>
    (typeof s.subdivision === 'string' || typeof s.subdivision === 'number') &&
    /^[a-z0-9-]{1,24}$/i.test(String(s.subdivision))
      ? { subdivision: String(s.subdivision) }
      : {},
  component: lazyRouteComponent(() => import('@/features/budgets/BudgetGridPage'), 'BudgetGridPage'),
});
const productsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/products',
  // ?new=1 opens the New product/service form ("+ New" → Add product/service).
  validateSearch: (s: Record<string, unknown>): { new?: '1' } =>
    s.new === '1' || s.new === 1 ? { new: '1' } : {},
  component: lazyRouteComponent(() => import('@/features/products/ProductsPage'), 'ProductsPage'),
});
const vendorsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/vendors',
  // ?new=1 opens the New vendor form ("+ New" → Add vendor).
  validateSearch: (s: Record<string, unknown>): { new?: '1' } =>
    s.new === '1' || s.new === 1 ? { new: '1' } : {},
  component: lazyRouteComponent(() => import('@/features/vendors/VendorsPage'), 'VendorsPage'),
});
const vendorDetailRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/vendors/$id',
  component: lazyRouteComponent(() => import('@/features/vendors/VendorDetailPage'), 'VendorDetailPage'),
});
// M7.2 projects, time and labor cost (design/m7-projects-time-web.md).
const projectsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/projects',
  // ?new=1 opens the New project drawer.
  validateSearch: (s: Record<string, unknown>): { new?: '1' } =>
    s.new === '1' || s.new === 1 ? { new: '1' } : {},
  component: lazyRouteComponent(() => import('@/features/projects/ProjectsPage'), 'ProjectsPage'),
});
const projectDetailRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/projects/$id',
  component: lazyRouteComponent(() => import('@/features/projects/ProjectDetailPage'), 'ProjectDetailPage'),
});
// M7-3d mileage (design/m7-po-1099-mileage.md). ?tab=vehicles opens the Vehicles tab.
const mileageRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/mileage',
  validateSearch: (s: Record<string, unknown>): { tab?: 'vehicles' } =>
    s.tab === 'vehicles' ? { tab: 'vehicles' } : {},
  component: lazyRouteComponent(() => import('@/features/mileage/MileagePage'), 'MileagePage'),
});
const timeRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/time',
  component: lazyRouteComponent(() => import('@/features/time/TimeEntriesPage'), 'TimeEntriesPage'),
});
const teamRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/team',
  component: lazyRouteComponent(() => import('@/features/team/EmployeesPage'), 'EmployeesPage'),
});
const timeNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/time/new',
  // ?projectId= preselects the project (project page → Add time).
  validateSearch: (s: Record<string, unknown>): { projectId?: string } => {
    const projectId = idSearch(s.projectId);
    return projectId ? { projectId } : {};
  },
  component: lazyRouteComponent(() => import('@/features/time/TimeActivityPage'), 'TimeActivityNewPage'),
});
const timesheetRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/time/timesheet',
  // ?worker=employee:<id>&week=<ISO date>; anything else is dropped (?worker=123 used to crash the page).
  validateSearch: timesheetSearch,
  component: lazyRouteComponent(() => import('@/features/time/TimesheetPage'), 'TimesheetPage'),
});
const timeEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/time/$id',
  component: lazyRouteComponent(() => import('@/features/time/TimeActivityPage'), 'TimeActivityEditPage'),
});
const allSalesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales/all',
  component: lazyRouteComponent(() => import('@/features/transactions/AllSalesPage'), 'AllSalesPage'),
});
/** M8b: the signed-in person's Sign-in & security page (account menu). */
const accountSecurityRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/account/security',
  component: lazyRouteComponent(() => import('@/features/security/SecurityPage'), 'SecurityPage'),
});
/**
 * G37: the engine sends a Google re-confirmation back to the classic path `/preferences/security?webauthn_reauth=`
 * (or `webauthn_reauth_error=`); open the web Security page with the same query.
 */
const preferencesSecurityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/preferences/security',
  beforeLoad: ({ location }) => {
    throw redirect({ href: `/account/security${location.searchStr}`, replace: true });
  },
});
/** M8 P5b: My profile (name, email, password) beside Sign-in & security. */
const accountProfileRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/account/profile',
  component: lazyRouteComponent(() => import('@/features/profile/ProfilePage'), 'ProfilePage'),
});
/** M8 P5b: Manage users (Users and Roles tabs) and the role editor. */
const manageUsersRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/users',
  validateSearch: (s: Record<string, unknown>): { tab?: 'roles' } =>
    s.tab === 'roles' ? { tab: 'roles' } : {},
  component: lazyRouteComponent(() => import('@/features/users/ManageUsersPage'), 'ManageUsersPage'),
});
/** M8-FX slice 2: currencies and exchange rates (design/m8-fx-multi-currency.md). */
const currenciesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/currencies',
  validateSearch: (s: Record<string, unknown>): { code?: string } =>
    typeof s.code === 'string' && /^[A-Za-z]{3}$/.test(s.code) ? { code: s.code.toUpperCase() } : {},
  component: lazyRouteComponent(() => import('@/features/currencies/CurrenciesPage'), 'CurrenciesPage'),
});
/** P10a: API keys (administrators; ADR-0003 G32). */
const apiKeysRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/api-keys',
  component: lazyRouteComponent(() => import('@/features/api-keys/ApiKeysPage'), 'ApiKeysPage'),
});
const newRoleRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/users/roles/new',
  component: lazyRouteComponent(() => import('@/features/users/RoleEditorPage'), 'RoleEditorPage'),
});
const editRoleRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/users/roles/$roleId',
  component: lazyRouteComponent(() => import('@/features/users/RoleEditorPage'), 'RoleEditorPage'),
});
const settingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings',
  validateSearch: (s: Record<string, unknown>): { tab?: string } =>
    typeof s.tab === 'string' ? { tab: s.tab } : {},
  component: lazyRouteComponent(() => import('@/features/settings/SettingsPage'), 'SettingsPage'),
});
const salesTaxRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales-tax',
  component: lazyRouteComponent(
    () => import('@/features/sales-tax/SalesTaxOverviewPage'),
    'SalesTaxOverviewPage',
  ),
});
const salesTaxAgencyRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales-tax/agencies/$agencyId',
  validateSearch: (s: Record<string, unknown>): { period?: string } =>
    typeof s.period === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.period) ? { period: s.period } : {},
  component: lazyRouteComponent(() => import('@/features/sales-tax/AgencyReturnsPage'), 'AgencyReturnsPage'),
});
const salesTaxPaymentsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales-tax/payments',
  component: lazyRouteComponent(
    () => import('@/features/sales-tax/SalesTaxPaymentsPage'),
    'SalesTaxPaymentsPage',
  ),
});
const salesTaxRatesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales-tax/rates',
  component: lazyRouteComponent(() => import('@/features/sales-tax/SalesTaxRatesPage'), 'SalesTaxRatesPage'),
});
const salesTaxLiabilityRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales-tax/liability',
  component: lazyRouteComponent(
    () => import('@/features/sales-tax/SalesTaxLiabilityPage'),
    'SalesTaxLiabilityPage',
  ),
});
const bankingRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/banking',
  component: lazyRouteComponent(
    () => import('@/features/banking/BankTransactionsPage'),
    'BankTransactionsPage',
  ),
});
const rulesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/rules',
  component: lazyRouteComponent(() => import('@/features/banking/rules/RulesPage'), 'RulesPage'),
});
const reconcileRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reconcile',
  validateSearch: (s: Record<string, unknown>): { accountId?: string } => {
    const accountId = idSearch(s.accountId);
    return accountId ? { accountId } : {};
  },
  component: lazyRouteComponent(
    () => import('@/features/banking/reconcile/ReconcileStartPage'),
    'ReconcileStartPage',
  ),
});
const reconcileHistoryRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reconcile/history',
  validateSearch: (s: Record<string, unknown>): { accountId?: string } => {
    const accountId = idSearch(s.accountId);
    return accountId ? { accountId } : {};
  },
  component: lazyRouteComponent(
    () => import('@/features/banking/reconcile/ReconcileHistoryPage'),
    'ReconcileHistoryPage',
  ),
});
const reconcileReportRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reconcile/$id/report',
  component: lazyRouteComponent(
    () => import('@/features/banking/reconcile/ReconcileReportPage'),
    'ReconcileReportPage',
  ),
});
const reconcileScreenRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/reconcile/$id',
  component: lazyRouteComponent(
    () => import('@/features/banking/reconcile/ReconcileScreen'),
    'ReconcileScreen',
  ),
});
const reportsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports',
  component: lazyRouteComponent(() => import('@/features/reports/ReportsCentrePage'), 'ReportsCentrePage'),
});
// One viewer for every report; the customisation lives in the search params (design/c3-reports.md).
const reportViewerRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/$key',
  validateSearch: (s: Record<string, unknown>): ReportSearch => parseReportSearch(s),
  component: lazyRouteComponent(() => import('@/features/reports/ReportRoute'), 'ReportRoute'),
});
const vendor1099Route = createRoute({
  getParentRoute: () => appLayout,
  path: '/1099',
  component: lazyRouteComponent(() => import('@/features/vendor-1099/Vendor1099Page'), 'Vendor1099Page'),
});
const tieOutRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/tie-out',
  component: lazyRouteComponent(() => import('@/features/tie-out/TieOutPage'), 'TieOutPage'),
});
const tieOutRunRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/tie-out/$runId',
  component: lazyRouteComponent(() => import('@/features/tie-out/TieOutRunPage'), 'TieOutRunPage'),
});
const openingBalancesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/migration/opening-balances',
  component: lazyRouteComponent(
    () => import('@/features/opening-balances/OpeningBalancesPage'),
    'OpeningBalancesPage',
  ),
});
const customFieldsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/custom-fields',
  component: lazyRouteComponent(
    () => import('@/features/custom-fields/CustomFieldsPage'),
    'CustomFieldsPage',
  ),
});
/** Gear: Payments settings live on the Payments tab of Account and settings. */
const paymentsSettingsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/settings/payments',
  beforeLoad: () => {
    throw redirect({ to: '/settings', search: { tab: 'payments' } });
  },
});
const accountingSettingsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/accounting',
  component: lazyRouteComponent(
    () => import('@/features/settings/AccountingSettingsSection'),
    'AccountingSettingsPage',
  ),
});
// M8 P9a (design/m8-p9-small-items.md): Gear and sidebar pages that were placeholders.
const auditLogRedirectRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/audit-log',
  beforeLoad: () => {
    throw redirect({ to: '/reports/$key', params: { key: 'audit-log' } });
  },
});
const tagsRedirectRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/tags',
  beforeLoad: () => {
    throw redirect({ to: '/classes' });
  },
});
const classesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/classes',
  component: lazyRouteComponent(() => import('@/features/dimensions/DimensionRoutes'), 'ClassesPage'),
});
const locationsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/locations',
  component: lazyRouteComponent(() => import('@/features/dimensions/DimensionRoutes'), 'LocationsPage'),
});
const exportRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/export',
  component: lazyRouteComponent(() => import('@/features/export/ExportPage'), 'ExportPage'),
});
const salesOverviewRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/sales',
  component: lazyRouteComponent(
    () => import('@/features/sales-overview/SalesOverviewPage'),
    'SalesOverviewPage',
  ),
});
const allListsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/lists',
  component: lazyRouteComponent(() => import('@/features/info/AllListsPage'), 'AllListsPage'),
});
const feedbackRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/feedback',
  component: lazyRouteComponent(() => import('@/features/info/FeedbackPage'), 'FeedbackPage'),
});
const privacyRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/privacy',
  component: lazyRouteComponent(() => import('@/features/info/PrivacyPage'), 'PrivacyPage'),
});
const newTypeRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/new/$type',
  // "+ New" → Add customer opens the customer form over the Customers list.
  beforeLoad: ({ params }) => {
    if (params.type === 'customer') throw redirect({ to: '/customers', search: { new: '1' } });
    if (params.type === 'vendor') throw redirect({ to: '/vendors', search: { new: '1' } });
    if (params.type === 'product') throw redirect({ to: '/products', search: { new: '1' } });
  },
  component: function NewType() {
    const { type } = newTypeRoute.useParams();
    return <PlaceholderPage path={`/new/${type}`} />;
  },
});
/** System admin (slice 1): own lazy bundle, linked from nowhere. */
const systemRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/system',
  component: lazyRouteComponent(() => import('@/features/system/SystemPage'), 'SystemPage'),
});
const splatRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '$',
  component: function Splat() {
    const { _splat } = splatRoute.useParams();
    return <PlaceholderPage path={`/${_splat ?? ''}`} />;
  },
});

const idSearch = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);

/** `?customerId=` preselects the customer on a new transaction form. */
const customerSearch = (s: Record<string, unknown>): { customerId?: string } => {
  const customerId = idSearch(s.customerId);
  return customerId ? { customerId } : {};
};

const invoiceNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/invoices/new',
  // ?fromEstimate= converts a whole estimate (B2): the form is prefilled and saved with from_estimate_id.
  validateSearch: (s: Record<string, unknown>): { customerId?: string; fromEstimate?: string } => {
    const fromEstimate = idSearch(s.fromEstimate);
    return { ...customerSearch(s), ...(fromEstimate ? { fromEstimate } : {}) };
  },
  component: lazyRouteComponent(() => import('@/features/invoices/InvoiceFormPage'), 'InvoiceFormPage'),
});
const invoiceEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/invoices/$id',
  // ?share=1 opens the Share link dialog (Save and share link on a new invoice).
  validateSearch: (s: Record<string, unknown>): { share?: '1' } =>
    s.share === '1' || s.share === 1 ? { share: '1' } : {},
  component: lazyRouteComponent(() => import('@/features/invoices/InvoiceFormPage'), 'InvoiceEditPage'),
});
const receivePaymentRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/receive-payment',
  validateSearch: (s: Record<string, unknown>): { customerId?: string; invoiceId?: string } => {
    const customerId = idSearch(s.customerId);
    const invoiceId = idSearch(s.invoiceId);
    return { ...(customerId ? { customerId } : {}), ...(invoiceId ? { invoiceId } : {}) };
  },
  component: lazyRouteComponent(() => import('@/features/payments/ReceivePaymentPage'), 'ReceivePaymentPage'),
});

const depositNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/deposits/new',
  validateSearch: (s: Record<string, unknown>): { customerId?: string } => {
    const customerId = idSearch(s.customerId);
    return customerId ? { customerId } : {};
  },
  component: lazyRouteComponent(
    () => import('@/features/deposits/CustomerDepositFormPage'),
    'CustomerDepositFormPage',
  ),
});
// M8 P2 money movement (design/m8-p2-money-movement.md): new + read-only view (with Void) per document.
const bankDepositFormPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/bank-deposits/new',
  component: lazyRouteComponent(() => import('@/features/money/BankDepositFormPage'), 'BankDepositFormPage'),
});
const bankDepositViewPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/bank-deposits/$id',
  component: lazyRouteComponent(() => import('@/features/money/BankDepositFormPage'), 'BankDepositViewPage'),
});
const transferFormPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/transfers/new',
  component: lazyRouteComponent(() => import('@/features/money/TransferFormPage'), 'TransferFormPage'),
});
const transferViewPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/transfers/$id',
  component: lazyRouteComponent(() => import('@/features/money/TransferFormPage'), 'TransferViewPage'),
});
const payDownCardFormPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/pay-down-credit-card/new',
  component: lazyRouteComponent(() => import('@/features/money/TransferFormPage'), 'PayDownCardFormPage'),
});
const payDownCardViewPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/pay-down-credit-card/$id',
  component: lazyRouteComponent(() => import('@/features/money/TransferFormPage'), 'PayDownCardViewPage'),
});
const cardCreditFormPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/credit-card-credits/new',
  component: lazyRouteComponent(() => import('@/features/money/CardCreditFormPage'), 'CardCreditFormPage'),
});
const cardCreditViewPageRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/credit-card-credits/$id',
  component: lazyRouteComponent(() => import('@/features/money/CardCreditFormPage'), 'CardCreditViewPage'),
});
const moneyRoutes = [
  bankDepositFormPageRoute,
  bankDepositViewPageRoute,
  transferFormPageRoute,
  transferViewPageRoute,
  payDownCardFormPageRoute,
  payDownCardViewPageRoute,
  cardCreditFormPageRoute,
  cardCreditViewPageRoute,
] as const;
/** P4c paid-at-sale forms; `?customerId=` preselects the customer (Customers row action). */
const salesReceiptNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/sales-receipts/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/sales-forms/SalesFormPage'), 'SalesReceiptNewPage'),
});
const salesReceiptViewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/sales-receipts/$id',
  component: lazyRouteComponent(() => import('@/features/sales-forms/SalesFormPage'), 'SalesReceiptViewPage'),
});
const refundReceiptNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/refund-receipts/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/sales-forms/SalesFormPage'), 'RefundReceiptNewPage'),
});
const refundReceiptViewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/refund-receipts/$id',
  component: lazyRouteComponent(
    () => import('@/features/sales-forms/SalesFormPage'),
    'RefundReceiptViewPage',
  ),
});
/** P4d credit memos (same form as the receipts). */
const creditMemoNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/credit-memos/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/sales-forms/SalesFormPage'), 'CreditMemoNewPage'),
});
const creditMemoViewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/credit-memos/$id',
  component: lazyRouteComponent(() => import('@/features/sales-forms/SalesFormPage'), 'CreditMemoViewPage'),
});
const salesFormRoutes = [
  salesReceiptNewRoute,
  salesReceiptViewRoute,
  refundReceiptNewRoute,
  refundReceiptViewRoute,
  creditMemoNewRoute,
  creditMemoViewRoute,
] as const;
/** ?vendorId= pre-fills the vendor/payee (actions on the Vendors list and vendor page). */
const vendorSearch = (s: Record<string, unknown>): { vendorId?: string } => {
  const vendorId = idSearch(s.vendorId);
  return vendorId ? { vendorId } : {};
};

const expenseNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/expenses/new',
  validateSearch: vendorSearch,
  component: lazyRouteComponent(() => import('@/features/expenses/ExpenseFormPage'), 'ExpenseFormPage'),
});
const checkNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/checks/new',
  validateSearch: vendorSearch,
  component: lazyRouteComponent(() => import('@/features/expenses/ExpenseFormPage'), 'CheckFormPage'),
});
const expenseEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/expenses/$id',
  component: lazyRouteComponent(() => import('@/features/expenses/ExpenseFormPage'), 'ExpenseEditPage'),
});
const billNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/bills/new',
  validateSearch: vendorSearch,
  component: lazyRouteComponent(() => import('@/features/bills/BillFormPage'), 'BillFormPage'),
});
/** P4d vendor credits; `?vendorId=` pre-fills the vendor (Vendors row action). */
const vendorCreditNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/vendor-credits/new',
  validateSearch: vendorSearch,
  component: lazyRouteComponent(
    () => import('@/features/vendor-credits/VendorCreditFormPage'),
    'VendorCreditNewPage',
  ),
});
const vendorCreditViewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/vendor-credits/$id',
  component: lazyRouteComponent(
    () => import('@/features/vendor-credits/VendorCreditFormPage'),
    'VendorCreditViewPage',
  ),
});
const billEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/bills/$id',
  component: lazyRouteComponent(() => import('@/features/bills/BillFormPage'), 'BillEditPage'),
});
const purchaseOrderNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/purchase-orders/new',
  validateSearch: vendorSearch,
  component: lazyRouteComponent(
    () => import('@/features/purchase-orders/PurchaseOrderFormPage'),
    'PurchaseOrderFormPage',
  ),
});
const purchaseOrderEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/purchase-orders/$id',
  component: lazyRouteComponent(
    () => import('@/features/purchase-orders/PurchaseOrderFormPage'),
    'PurchaseOrderEditPage',
  ),
});
const payBillsRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/pay-bills',
  validateSearch: (s: Record<string, unknown>): { billId?: string; vendorId?: string } => {
    const billId = idSearch(s.billId);
    return { ...(billId ? { billId } : {}), ...vendorSearch(s) };
  },
  component: lazyRouteComponent(() => import('@/features/bills/PayBillsPage'), 'PayBillsPage'),
});

// Estimates, delayed charges/credits and statements (design/m3-estimates-delayed-statements.md).
const estimatesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/estimates',
  component: lazyRouteComponent(() => import('@/features/estimates/EstimatesPage'), 'EstimatesPage'),
});
const estimateNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/estimates/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/estimates/EstimateFormPage'), 'EstimateFormPage'),
});
const estimateEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/estimates/$id',
  component: lazyRouteComponent(() => import('@/features/estimates/EstimateFormPage'), 'EstimateEditPage'),
});
const delayedChargeNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/delayed-charges/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/delayed/DelayedFormPage'), 'DelayedChargePage'),
});
const delayedCreditNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/delayed-credits/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/delayed/DelayedFormPage'), 'DelayedCreditPage'),
});
const delayedEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/delayed/$id',
  component: lazyRouteComponent(() => import('@/features/delayed/DelayedFormPage'), 'DelayedEditPage'),
});
const statementNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/statements/new',
  validateSearch: customerSearch,
  component: lazyRouteComponent(() => import('@/features/statements/StatementFormPage'), 'StatementFormPage'),
});
/** The customer's acceptance page: public, no session and no shell. */
const publicEstimateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/estimate/$token',
  component: lazyRouteComponent(
    () => import('@/features/public-estimate/PublicEstimatePage'),
    'PublicEstimatePage',
  ),
});
/** The test payment provider's checkout: public, no session and no shell (dev/demo installs only). */
const testCheckoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pay/test/$providerRef',
  component: lazyRouteComponent(
    () => import('@/features/test-checkout/TestCheckoutPage'),
    'TestCheckoutPage',
  ),
});
/** M7b public pages: the shared invoice link and the customer portal (no session, no shell). */
const publicInvoiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invoice/$token',
  component: lazyRouteComponent(() => import('@/features/portal/PublicInvoicePage'), 'PublicInvoicePage'),
});
const portalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portal/$token',
  component: lazyRouteComponent(() => import('@/features/portal/PortalPage'), 'PortalPage'),
});
const portalInvoiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portal/$token/invoices/$invoiceId',
  component: lazyRouteComponent(() => import('@/features/portal/PortalPage'), 'PortalInvoicePage'),
});
const portalEstimateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portal/$token/estimates/$estimateId',
  component: lazyRouteComponent(() => import('@/features/portal/PortalPage'), 'PortalEstimatePage'),
});
const journalNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/journal-entries/new',
  // ?reverseOf= opens a new entry that reverses a saved one (Reverse, spec 3.17).
  validateSearch: (s: Record<string, unknown>): { reverseOf?: string } => {
    const reverseOf = idSearch(s.reverseOf);
    return reverseOf ? { reverseOf } : {};
  },
  component: lazyRouteComponent(() => import('@/features/journal/JournalEntryPage'), 'JournalEntryPage'),
});
const journalEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/journal-entries/$id',
  component: lazyRouteComponent(() => import('@/features/journal/JournalEntryPage'), 'JournalEntryEditPage'),
});

// M1 QuickBooks Online import (Team Ops): the hub and one wizard per data type.
const migrationRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/migration',
  component: lazyRouteComponent(() => import('@/features/import/ImportHubPage'), 'ImportHubPage'),
});
const migrationResourceRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/migration/$resource',
  component: lazyRouteComponent(() => import('@/features/import/ImportWizardPage'), 'ImportWizardPage'),
});

// M7.4d custom report builder (design/m7-report-builder.md); `id` opens a saved builder report.
const reportBuilderRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/builder',
  validateSearch: (s: Record<string, unknown>): { id?: number } => {
    const id = Number(s.id);
    return Number.isInteger(id) && id > 0 ? { id } : {};
  },
  component: lazyRouteComponent(
    () => import('@/features/report-builder/ReportBuilderRoute'),
    'ReportBuilderRoute',
  ),
});
// M7.4e report email schedules (features/report-schedules).
const reportSchedulesRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/schedules',
  component: lazyRouteComponent(
    () => import('@/features/report-schedules/ReportSchedulesPage'),
    'ReportSchedulesPage',
  ),
});
const reportScheduleNewRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/schedules/new',
  validateSearch: (s: Record<string, unknown>): ScheduleSearch => parseScheduleSearch(s),
  component: lazyRouteComponent(
    () => import('@/features/report-schedules/ScheduleFormPage'),
    'NewSchedulePage',
  ),
});
const reportScheduleEditRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/reports/schedules/$id',
  component: lazyRouteComponent(
    () => import('@/features/report-schedules/ScheduleFormPage'),
    'EditSchedulePage',
  ),
});
const recipientDomainsRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/report-email',
  component: lazyRouteComponent(
    () => import('@/features/report-schedules/RecipientDomainsPage'),
    'RecipientDomainsPage',
  ),
});
const reportScheduleRoutes = [reportSchedulesRoute, reportScheduleNewRoute, reportScheduleEditRoute];

// M8 P6 find and fix transactions (design/m8-p6-find-fix.md): Bill payments list, saved received and bill payment
// forms, and product / account edit forms opened by id (from the top-bar search).
const billPaymentsRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/bill-payments',
  component: lazyRouteComponent(
    () => import('@/features/bill-payments/BillPaymentsPage'),
    'BillPaymentsPage',
  ),
});
const productEditRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/products/$id',
  component: lazyRouteComponent(() => import('@/features/products/ProductsPage'), 'ProductsPage'),
});
const accountEditRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/chart-of-accounts/$id',
  component: lazyRouteComponent(
    () => import('@/features/accounts/ChartOfAccountsPage'),
    'ChartOfAccountsPage',
  ),
});
const paymentEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/payments/$id',
  component: lazyRouteComponent(
    () => import('@/features/payments/ReceivePaymentPage'),
    'ReceivePaymentEditPage',
  ),
});
const billPaymentEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/bill-payments/$id',
  component: lazyRouteComponent(
    () => import('@/features/bill-payments/BillPaymentFormPage'),
    'BillPaymentFormPage',
  ),
});
const findFixAppRoutes = [billPaymentsRoute, productEditRoute, accountEditRoute];
// M8 P8 inventory qty adjustment (G19) and custom form styles (G18), design/m8-p8-inventory-styles.md.
const adjustmentsListRoute = createRoute({
  getParentRoute: () => appLayout,
  path: '/inventory-adjustments',
  component: lazyRouteComponent(
    () => import('@/features/inventory/InventoryAdjustmentsPage'),
    'InventoryAdjustmentsPage',
  ),
});
const adjustmentNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/inventory-adjustments/new',
  // ?itemId= prefills a product (Products row action "Adjust quantity").
  validateSearch: (s: Record<string, unknown>): { itemId?: string } =>
    typeof s.itemId === 'string' || typeof s.itemId === 'number' ? { itemId: String(s.itemId) } : {},
  component: lazyRouteComponent(
    () => import('@/features/inventory/InventoryAdjustmentFormPage'),
    'InventoryAdjustmentFormPage',
  ),
});
const adjustmentViewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/inventory-adjustments/$id',
  component: lazyRouteComponent(
    () => import('@/features/inventory/InventoryAdjustmentFormPage'),
    'InventoryAdjustmentViewPage',
  ),
});
const formStylesRoute = createRoute({
  getParentRoute: () => settingsLayout,
  path: '/settings/forms',
  component: lazyRouteComponent(() => import('@/features/form-styles/FormStylesPage'), 'FormStylesPage'),
});
const formStyleSearch = (s: Record<string, unknown>): { type?: string } =>
  typeof s.type === 'string' ? { type: s.type } : {};
const formStyleNewRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/settings/forms/new',
  validateSearch: formStyleSearch,
  component: lazyRouteComponent(
    () => import('@/features/form-styles/FormStyleEditorPage'),
    'FormStyleEditorPage',
  ),
});
const formStyleEditRoute = createRoute({
  getParentRoute: () => formLayout,
  path: '/settings/forms/$id',
  validateSearch: formStyleSearch,
  component: lazyRouteComponent(
    () => import('@/features/form-styles/FormStyleEditorPage'),
    'FormStyleEditorPage',
  ),
});
const p8AppRoutes = [adjustmentsListRoute];
const p8FormRoutes = [adjustmentNewRoute, adjustmentViewRoute, formStyleNewRoute, formStyleEditRoute];

const findFixFormRoutes = [paymentEditRoute, billPaymentEditRoute];

const routeTree = rootRoute.addChildren([
  loginRoute,
  googleCallbackRoute,
  preferencesSecurityRoute,
  loginVerifyRoute,
  loginSetupRoute,
  signupRoute,
  forgotPasswordRoute,
  sendResetPasswordRoute,
  resetPasswordRoute,
  acceptInviteRoute,
  confirmEmailRoute,
  onboardingLayout.addChildren([verifyEmailRoute, setupRoute]),
  publicEstimateRoute,
  testCheckoutRoute,
  publicInvoiceRoute,
  portalRoute,
  portalInvoiceRoute,
  portalEstimateRoute,
  appLayout.addChildren([
    settingsLayout.addChildren([
      manageUsersRoute,
      apiKeysRoute,
      newRoleRoute,
      editRoleRoute,
      settingsRoute,
      customFieldsRoute,
      accountingSettingsRoute,
      recipientDomainsRoute,
      formStylesRoute,
    ]),
    migrationRoute,
    migrationResourceRoute,
    indexRoute,
    dashboardRoute,
    accountSecurityRoute,
    accountProfileRoute,
    currenciesRoute,
    customersRoute,
    customerDetailRoute,
    invoicesRoute,
    expensesRoute,
    billsRoute,
    purchaseOrdersRoute,
    chartOfAccountsRoute,
    journalsRoute,
    registerRoute,
    attachmentsRoute,
    switchCompanyRoute,
    depositsRoute,
    recurringRoute,
    budgetsRoute,
    budgetGridRoute,
    productsRoute,
    vendorsRoute,
    vendorDetailRoute,
    projectsRoute,
    projectDetailRoute,
    timeRoute,
    mileageRoute,
    teamRoute,
    allSalesRoute,
    salesTaxRoute,
    salesTaxAgencyRoute,
    salesTaxPaymentsRoute,
    salesTaxRatesRoute,
    salesTaxLiabilityRoute,
    bankingRoute,
    rulesRoute,
    reconcileRoute,
    reconcileHistoryRoute,
    reconcileReportRoute,
    reportsRoute,
    tieOutRoute,
    vendor1099Route,
    tieOutRunRoute,
    openingBalancesRoute,
    paymentsSettingsRoute,
    estimatesRoute,
    reportViewerRoute,
    reportBuilderRoute,
    auditLogRedirectRoute,
    tagsRedirectRoute,
    classesRoute,
    locationsRoute,
    exportRoute,
    salesOverviewRoute,
    allListsRoute,
    feedbackRoute,
    privacyRoute,
    newTypeRoute,
    ...reportScheduleRoutes,
    ...findFixAppRoutes,
    ...p8AppRoutes,
    systemRoute,
    splatRoute,
  ]),
  formLayout.addChildren([
    newCompanyRoute,
    invoiceNewRoute,
    invoiceEditRoute,
    receivePaymentRoute,
    depositNewRoute,
    expenseNewRoute,
    checkNewRoute,
    expenseEditRoute,
    billNewRoute,
    billEditRoute,
    vendorCreditNewRoute,
    vendorCreditViewRoute,
    purchaseOrderNewRoute,
    purchaseOrderEditRoute,
    payBillsRoute,
    reconcileScreenRoute,
    estimateNewRoute,
    estimateEditRoute,
    delayedChargeNewRoute,
    delayedCreditNewRoute,
    delayedEditRoute,
    statementNewRoute,
    journalNewRoute,
    journalEditRoute,
    timeNewRoute,
    timesheetRoute,
    timeEditRoute,
    ...moneyRoutes,
    ...salesFormRoutes,
    ...findFixFormRoutes,
    ...p8FormRoutes,
  ]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });
trackReturnLocation(router);

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
