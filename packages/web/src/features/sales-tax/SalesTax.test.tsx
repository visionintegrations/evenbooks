import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { ToastProvider } from '@/components/ui/toast';
import type { SalesTaxRate, TaxAgency, TaxPeriod } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { mockSource, resetMockState } from '@/mocks/api';
import { CombinedRateDialog, TaxPaymentDialog } from './SalesTaxDialogs';
import { SalesTaxOverviewPage } from './SalesTaxOverviewPage';
import { SalesTaxRatesPage } from './SalesTaxRatesPage';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const role = (...pairs: [string, string][]) => pairs.map(([subject, action]) => ({ subject, action }));

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

function renderPage(path: string, component: () => ReactNode) {
  const root = createRootRoute();
  const paths = [
    '/sales-tax',
    '/sales-tax/agencies/$agencyId',
    '/sales-tax/payments',
    '/sales-tax/rates',
    '/sales-tax/liability',
  ];
  const router = createRouter({
    routeTree: root.addChildren(
      paths.map((p) =>
        createRoute({ getParentRoute: () => root, path: p, component: p === path ? component : () => null }),
      ),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(wrap(<RouterProvider router={router} />));
}

const renderOverview = () => renderPage('/sales-tax', SalesTaxOverviewPage);

describe('<SalesTaxOverviewPage /> on sample data', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('lists each agency with its current period, amount owed and status', async () => {
    renderOverview();
    const table = await screen.findByRole('table', { name: 'Tax agencies' });
    expect(within(table).getByText('Northfield State Tax Office')).toBeInTheDocument();
    expect(within(table).getByText('Riverbend City Finance')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(table).getAllByText(/Upcoming|Due|Overdue|Filed/).length).toBeGreaterThan(0),
    );
    expect(screen.getByTestId('sales-tax-owed').textContent).toMatch(/^\$[\d,]+\.\d{2}$/);
    expect(screen.getByRole('button', { name: 'Add agency' })).toBeInTheDocument();
  });

  it('totals only the agencies the column filters match, and says so', async () => {
    renderOverview();
    await screen.findByRole('table', { name: 'Tax agencies' });
    await screen.findByLabelText('Filter Agency');
    const total = () => screen.getByTestId('sales-tax-owed').textContent;
    await waitFor(() => expect(total()).not.toBe('$0.00'));
    fireEvent.change(screen.getByLabelText('Filter Agency'), { target: { value: 'no such agency' } });
    await waitFor(() => expect(total()).toBe('$0.00'));
    expect(screen.getByText('Total owed (matching agencies)')).toBeInTheDocument();
  });

  it('hides actions the role does not allow', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['TaxRate', 'View']));
    renderOverview();
    const table = await screen.findByRole('table', { name: 'Tax agencies' });
    await waitFor(() => expect(within(table).getAllByRole('button', { name: 'View return' }).length).toBe(2));
    expect(screen.queryByRole('button', { name: 'Add agency' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: 'File return' })).not.toBeInTheDocument();
  });

  it('offers Add agency to a role with Create only (the engine checks Create and Edit separately)', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['TaxRate', 'View'], ['TaxRate', 'Create']));
    renderOverview();
    expect(await screen.findByRole('button', { name: 'Add agency' })).toBeInTheDocument();
  });
});

describe('<SalesTaxRatesPage /> permissions', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('splits Create (new combined rate) from Edit (assign agency, edit combined rate)', async () => {
    const spy = vi
      .spyOn(mockSource, 'abilities')
      .mockResolvedValue(role(['TaxRate', 'View'], ['TaxRate', 'Create']));
    const { unmount } = renderPage('/sales-tax/rates', SalesTaxRatesPage);
    expect(await screen.findByRole('button', { name: 'New combined rate' })).toBeInTheDocument();
    await screen.findByRole('table', { name: 'Combined rates' });
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Agency for /)).not.toBeInTheDocument();
    unmount();

    spy.mockResolvedValue(role(['TaxRate', 'View'], ['TaxRate', 'Edit']));
    renderPage('/sales-tax/rates', SalesTaxRatesPage);
    expect((await screen.findAllByRole('button', { name: /^Edit / })).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(/^Agency for /).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'New combined rate' })).not.toBeInTheDocument();
  });
});

describe('sample-data rules (mirror SalesTax.service)', () => {
  beforeEach(() => resetMockState());

  async function filedPeriod() {
    const { periods } = await mockSource.taxPeriods('ag1');
    const p = periods[0]!;
    await mockSource.fileTaxReturn('ag1', p.periodStart);
    return p;
  }

  it('pays a filed period, and voids that payment', async () => {
    const p = await filedPeriod();
    const { id } = await mockSource.recordTaxPayment({
      agencyId: 'ag1',
      periodStart: p.periodStart,
      paymentDate: '2026-12-01',
      amount: 1000,
      bankAccountId: 'b1',
      referenceNo: '',
      memo: '',
      fileReturn: true,
    });
    const after = (await mockSource.taxPeriods('ag1')).periods[0]!;
    expect(after.owed).toBe(p.owed - 1000);
    expect(after.filedAmounts?.owed).toBe(p.owed); // the filed snapshot stays as it was
    await expect(mockSource.voidTaxPayment(id, '')).resolves.toBeUndefined();
  });

  it('refuses an adjustment, or voiding one, in a filed period', async () => {
    const { periods } = await mockSource.taxPeriods('ag1');
    const p = periods[0]!;
    const { id } = await mockSource.recordTaxAdjustment({
      agencyId: 'ag1',
      periodStart: p.periodStart,
      adjustmentDate: '2026-12-01',
      amount: -500,
      accountId: 'a1',
      reason: 'credit',
      memo: '',
    });
    await mockSource.fileTaxReturn('ag1', p.periodStart);
    await expect(
      mockSource.recordTaxAdjustment({
        agencyId: 'ag1',
        periodStart: p.periodStart,
        adjustmentDate: '2026-12-01',
        amount: -500,
        accountId: 'a1',
        reason: 'credit',
        memo: '',
      }),
    ).rejects.toThrow(/already filed/);
    await expect(mockSource.voidTaxPayment(id, '')).rejects.toThrow(/already filed/);
  });
});

const AGENCY: TaxAgency = {
  id: 'ag1',
  name: 'Northfield State Tax Office',
  filingFrequency: 'quarterly',
  startDate: '2026-01-01',
  reportingMethod: 'accrual',
  registrationNumber: '',
  active: true,
  rateIds: [],
};
const PERIOD: TaxPeriod = {
  periodStart: '2026-07-01',
  periodEnd: '2026-09-30',
  filed: false,
  filedAt: null,
  filedAmounts: null,
  collected: 81025,
  adjusted: 0,
  paid: 0,
  owed: 81025,
};

describe('<TaxPaymentDialog />', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  function renderDialog(onDone = vi.fn(), periods = [PERIOD]) {
    render(
      wrap(
        <Dialog open>
          <TaxPaymentDialog agency={AGENCY} periods={periods} onDone={onDone} />
        </Dialog>,
      ),
    );
    return onDone;
  }

  it('lists filed periods too: a return is usually filed first, then paid', async () => {
    renderDialog(vi.fn(), [{ ...PERIOD, filed: true, filedAt: '2026-10-05' }]);
    const option = within(screen.getByLabelText('Period')).getByRole('option', { name: /filed/ });
    expect((option as HTMLOptionElement).value).toBe('2026-07-01');
  });

  it('offers "also mark as filed" only to a role that can file', async () => {
    const spy = vi
      .spyOn(mockSource, 'abilities')
      .mockResolvedValue(role(['TaxRate', 'Create'], ['Cashflow', 'Create']));
    renderDialog();
    await screen.findByLabelText('Pay from');
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByLabelText(/Also mark this period/)).not.toBeInTheDocument();
  });

  it('shows "also mark as filed" when the role can file', async () => {
    renderDialog();
    expect(await screen.findByLabelText(/Also mark this period/)).toBeInTheDocument();
  });

  it('requires a period, an account and an amount more than zero, then saves cents', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'recordTaxPayment').mockResolvedValue({ id: 'tp1' });
    const onDone = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(screen.getByText('Choose the period this pays')).toBeInTheDocument();
    expect(screen.getByText('Enter an amount more than zero')).toBeInTheDocument();
    expect(screen.getByText('Choose the account the money comes from')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText('Period'), '2026-07-01');
    expect(screen.getByLabelText('Amount')).toHaveValue('810.25');
    await user.clear(screen.getByLabelText('Amount'));
    await user.type(screen.getByLabelText('Amount'), '0.29');
    const payFrom = await screen.findByLabelText('Pay from');
    await waitFor(() => expect(within(payFrom).getAllByRole('option').length).toBeGreaterThan(1));
    const bank = within(payFrom).getAllByRole('option')[1] as HTMLOptionElement;
    await user.selectOptions(payFrom, bank.value);
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        agencyId: 'ag1',
        periodStart: '2026-07-01',
        amount: 29,
        bankAccountId: bank.value,
      }),
    );
  });

  it('shows a filed period or a missing permission in plain words', async () => {
    const user = userEvent.setup();
    vi.spyOn(mockSource, 'recordTaxPayment')
      .mockRejectedValueOnce(new ApiError('raw', 400, ['TAX_PERIOD_FILED']))
      .mockRejectedValueOnce(new ApiError('You do not have permission to create Cashflow', 403));
    renderDialog();
    await user.selectOptions(screen.getByLabelText('Period'), '2026-07-01');
    const payFrom = await screen.findByLabelText('Pay from');
    await waitFor(() => expect(within(payFrom).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(payFrom, (within(payFrom).getAllByRole('option')[1] as HTMLOptionElement).value);
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByText(/This period is already filed/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByText(/Your role doesn’t allow this/)).toBeInTheDocument();
  });
});

const RATES: SalesTaxRate[] = [
  {
    id: 'r1',
    name: 'State',
    code: 'S',
    rate: 6.25,
    active: true,
    isCombined: false,
    agencyId: 'ag1',
    agencyName: 'A',
    components: [],
    description: null,
  },
  {
    id: 'r2',
    name: 'City',
    code: 'C',
    rate: 1.5,
    active: true,
    isCombined: false,
    agencyId: 'ag2',
    agencyName: 'B',
    components: [],
    description: null,
  },
  {
    id: 'r3',
    name: 'City + State',
    code: 'CS',
    rate: 7.75,
    active: true,
    isCombined: true,
    agencyId: null,
    agencyName: null,
    description: 'Downtown shops',
    // Saved order: City first (the list below shows State first).
    components: [
      { id: 'r2', name: 'City', rate: 1.5, agencyId: 'ag2', agencyName: 'B' },
      { id: 'r1', name: 'State', rate: 6.25, agencyId: 'ag1', agencyName: 'A' },
    ],
  },
];

describe('<CombinedRateDialog /> editing', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('shows the saved description and keeps the saved part order after untick + retick', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'saveCombinedRate').mockResolvedValue(undefined);
    const onDone = vi.fn();
    render(
      wrap(
        <Dialog open>
          <CombinedRateDialog rate={RATES[2]!} rates={RATES} onDone={onDone} />
        </Dialog>,
      ),
    );
    expect(screen.getByLabelText('Description (optional)')).toHaveValue('Downtown shops');
    const city = screen.getByRole('checkbox', { name: /City/ });
    await user.click(city);
    await user.click(city);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith(
      'r3',
      expect.objectContaining({ componentIds: ['r2', 'r1'], description: 'Downtown shops' }),
    );
  });

  it('leaves the description alone when it could not be read', async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(mockSource, 'saveCombinedRate').mockResolvedValue(undefined);
    const onDone = vi.fn();
    render(
      wrap(
        <Dialog open>
          <CombinedRateDialog rate={{ ...RATES[2]!, description: null }} rates={RATES} onDone={onDone} />
        </Dialog>,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(save.mock.calls[0]![1].description).toBeUndefined();
  });
});
