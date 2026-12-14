import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { renderRoute } from '@/test/render-route';
import { InvoiceFormPage } from './InvoiceFormPage';

const WAIT = { timeout: 5000 };

describe('<InvoiceFormPage /> billable expenses on sample data (M7-3b)', () => {
  beforeEach(() => resetMockState());

  // The waits get WAIT instead of Testing Library's 1 s default: under full-suite load the first route render can take
  // longer than that (this test flaked once at 1.18 s).
  it('adds an unbilled charge with its markup and needs no product line of its own', async () => {
    await mockSource.saveBillableSettings({
      enabled: true,
      defaultMarkupPercent: 10,
      incomeAccountId: null,
      markupAccountId: null,
    });
    const user = userEvent.setup();
    renderRoute(() => <InvoiceFormPage />, {
      routePath: '/invoices/new',
      url: '/invoices/new?customerId=c01',
    });
    expect(await screen.findByText(/2 billable expenses are ready to invoice/, {}, WAIT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add to invoice' }));
    const table = await screen.findByRole('table', { name: 'Billable expenses' }, WAIT);
    const row = within(table).getByText('Rental chairs').closest('tr')!;
    expect(row).toHaveTextContent('$198.00'); // 180.00 + 10 %
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    await user.keyboard('{Escape}');

    const added = await screen.findByRole('table', { name: 'Added billable expenses' }, WAIT);
    expect(added).toHaveTextContent('$198.00');
    expect(screen.getByText(/added on save/)).toHaveTextContent(/Billable expenses \$198\.00/);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const charges = await mockSource.billableCharges({ customerId: 'c01' });
      expect(charges.find((c) => c.id === 'bc1')).toMatchObject({ status: 'billed', markupAmount: 1800 });
    }, WAIT);
    const invoices = await mockSource.invoices({ customerId: 'c01' });
    expect(invoices.some((i) => i.total === 19800)).toBe(true);
  }, 20_000);
});
