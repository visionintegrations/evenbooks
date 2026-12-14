import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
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
import type { TaxAgency, TaxPeriod } from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { mockSource, resetMockState } from '@/mocks/api';
import { TaxPaymentDialog } from './SalesTaxDialogs';
import { SalesTaxOverviewPage } from './SalesTaxOverviewPage';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const NONE = {
  manage: false,
  file: false,
  pay: false,
  adjust: false,
  voidPayment: false,
  voidAdjustment: false,
};

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

function renderOverview() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: '/sales-tax',
    component: SalesTaxOverviewPage,
  });
  const stub = (path: string) => createRoute({ getParentRoute: () => root, path, component: () => null });
  const router = createRouter({
    routeTree: root.addChildren([
      page,
      stub('/sales-tax/agencies/$agencyId'),
      stub('/sales-tax/payments'),
      stub('/sales-tax/rates'),
      stub('/sales-tax/liability'),
    ]),
    history: createMemoryHistory({ initialEntries: ['/sales-tax'] }),
  });
  return render(wrap(<RouterProvider router={router} />));
}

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

  it('hides actions the role does not allow', async () => {
    vi.spyOn(mockSource, 'salesTaxAbilities').mockResolvedValue(NONE);
    renderOverview();
    const table = await screen.findByRole('table', { name: 'Tax agencies' });
    await waitFor(() => expect(within(table).getAllByRole('button', { name: 'View return' }).length).toBe(2));
    expect(screen.queryByRole('button', { name: 'Add agency' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: 'File return' })).not.toBeInTheDocument();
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

  function renderDialog(onDone = vi.fn()) {
    render(
      wrap(
        <Dialog open>
          <TaxPaymentDialog agency={AGENCY} periods={[PERIOD]} onDone={onDone} />
        </Dialog>,
      ),
    );
    return onDone;
  }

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
