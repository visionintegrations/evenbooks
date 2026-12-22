import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { todayIso } from '@/lib/dates';
import { homeRanges } from '@/data/home';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { DashboardPage } from './DashboardPage';

const cell = (value: string) => ({ value });
const prow = (id: string, name: string, v: string) => ({ id, cells: [cell(name), cell(v)], rowTypes: [] });
const pnlBody = {
  table: {
    columns: [
      { key: 'name', label: 'Account' },
      { key: 'total', label: 'Total' },
    ],
    rows: [
      prow('INCOME', 'Income', '$0.00'),
      prow('EXPENSES', 'Expenses', '$0.00'),
      prow('NET_INCOME', 'Net Income', '$0.00'),
    ],
  },
};

const account = (id: number, name: string, balance: string) => ({
  id,
  name,
  accountType: 'bank',
  currencyCode: 'USD',
  booksBalance: balance,
  toReview: 0,
});

interface Stub {
  denyPnl?: boolean;
  accounts?: ReturnType<typeof account>[];
  body?: typeof pnlBody;
}

/** `reads` collects the date range of every P&L report asked for. */
function engine(opts: Stub = {}, reads: string[] = []) {
  return stubEngine((req) => {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/api/reports/profit-loss-sheet' && !url.searchParams.get('displayColumnsBy'))
      reads.push(`${url.searchParams.get('fromDate')}..${url.searchParams.get('toDate')}`);
    if (p === '/api/dashboard/boot') return { body: { abilities: [{ subject: 'all', action: 'manage' }] } };
    if (p === '/api/auth/account')
      return { body: { id: 1, firstName: 'Jordan', lastName: 'Lee', email: 'j@example.test' } };
    if (p === '/api/reports/profit-loss-sheet')
      return opts.denyPnl ? { status: 403, body: { message: 'no' } } : { body: opts.body ?? pnlBody };
    if (p === '/api/ob/bank-feed/accounts') return { body: { accounts: opts.accounts ?? [] } };
    if (['/api/sale-invoices', '/api/payments-received', '/api/bills'].includes(p))
      return { body: { data: [], pagination: { total: 0 } } };
    if (p === '/api/ob/fx/settings' || p.includes('/fx')) return { status: 404, body: {} };
    return undefined;
  });
}

const SAMPLE = [/Alex/, /18,422/, /48,261/, /Business Checking/];

describe('Home with the real engine', () => {
  beforeEach(() => {
    resetAbilities();
    localStorage.clear();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'j@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('every shortcut opens a screen that exists, not the "not built yet" page', async () => {
    engine();
    const { container } = renderRoute(DashboardPage, { routePath: '/dashboard' });
    await screen.findByText('No expenses this month.');
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(
      expect.arrayContaining(['/invoices/new', '/expenses/new', '/receive-payment', '/pay-bills']),
    );
    expect(hrefs.filter((h) => h?.startsWith('/new/'))).toEqual([]);
  });

  it('a new company shows zeros, the user name and next steps, and no sample figures', async () => {
    engine();
    const { container } = renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText(/Jordan/)).toBeInTheDocument();
    expect(await screen.findByText('No bank accounts yet.')).toBeInTheDocument();
    expect(screen.getByText('No invoices yet.')).toBeInTheDocument();
    expect(screen.getByText('No expenses this month.')).toBeInTheDocument();
    expect(screen.getAllByText('$0.00').length).toBeGreaterThan(2);
    for (const re of SAMPLE) expect(container.textContent).not.toMatch(re);
  });

  it('hides a card the role may not see', async () => {
    engine({ denyPnl: true });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText('No bank accounts yet.')).toBeInTheDocument();
    expect(screen.queryByText('Net profit')).toBeNull();
    expect(screen.queryByText('Sales')).toBeNull();
  });

  it('changes one tile, reads only that period and its comparison, and remembers it per user', async () => {
    const reads: string[] = [];
    engine({}, reads);
    const user = userEvent.setup();
    const first = renderRoute(DashboardPage, { routePath: '/dashboard' });
    await screen.findByText('No expenses this month.');
    const before = reads.length;

    await user.selectOptions(screen.getByLabelText('Period for Expenses'), 'Last month');
    expect(await screen.findByText('No expenses last month.')).toBeInTheDocument();
    const { current, previous } = homeRanges('last_month', todayIso());
    expect(reads.slice(before).sort()).toEqual(
      [`${previous.from}..${previous.to}`, `${current.from}..${current.to}`].sort(),
    );
    expect(screen.getByLabelText('Period for Profit & loss')).toHaveValue('this_month');
    expect(localStorage.getItem('evenbooks.dashboard.period.org1.j@example.test.expenses')).toBe(
      '"last_month"',
    );

    first.unmount();
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByLabelText('Period for Expenses')).toHaveValue('last_month');
  });

  it('shows cost of goods sold, so the lines add up to net profit, compared with the chosen period', async () => {
    const rows = [
      prow('INCOME', 'Income', '$1,000.00'),
      prow('COST_OF_SALES', 'Cost of sales', '$300.00'),
      prow('EXPENSES', 'Expenses', '$200.00'),
      prow('OTHER_INCOME', 'Other income', '$50.00'),
      prow('NET_INCOME', 'Net Income', '$550.00'),
    ];
    engine({ body: { table: { ...pnlBody.table, rows } } });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    const tile = within(await screen.findByRole('group', { name: 'Profit & loss' }));
    expect(await tile.findByText('Cost of goods sold')).toBeInTheDocument();
    for (const value of ['$550.00', '$1,000.00', '-$300.00', '-$200.00', '$50.00'])
      expect(tile.getByText(value)).toBeInTheDocument();
    expect(tile.queryByText('Other expenses')).toBeNull();
    expect(tile.getByText('0% from same period last month')).toBeInTheDocument();
  });

  it('lists accounts in a scrollable region, empty ones last, each opening its register', async () => {
    engine({ accounts: [account(7, 'Old savings', '0'), account(8, 'Operating', '125.00')] });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    const list = await screen.findByRole('region', { name: 'Bank account list' });
    expect(list).toHaveAttribute('tabindex', '0');
    expect(
      within(list)
        .getAllByRole('link')
        .map((a) => [a.textContent, a.getAttribute('href')]),
    ).toEqual([
      ['Operating', '/register/8'],
      ['Old savings', '/register/7'],
    ]);
    expect(screen.getByRole('link', { name: 'Go to registers' })).toHaveAttribute(
      'href',
      '/chart-of-accounts',
    );
    expect(screen.getByRole('link', { name: 'Connect accounts' })).toBeInTheDocument();
  });
});

describe('Home with sample data', () => {
  afterEach(() => setSession(null));
  it('still shows the sample company', async () => {
    setSession({ mode: 'demo', token: '', organizationId: 'demo', email: 'demo@example.test' });
    renderRoute(DashboardPage, { routePath: '/dashboard' });
    expect(await screen.findByText(/Alex/)).toBeInTheDocument();
    expect(await screen.findByText('Business Checking')).toBeInTheDocument();
  });
});
