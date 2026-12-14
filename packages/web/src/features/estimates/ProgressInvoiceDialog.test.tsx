import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EstimateProgressLine, ProgressInvoiceInput } from '@/data/sales-docs';
import { renderRoute } from '@/test/render-route';
import { ProgressForm } from './ProgressInvoiceDialog';

const createProgressInvoice =
  vi.fn<(id: string, input: ProgressInvoiceInput) => Promise<{ invoiceId: string }>>();
let failWith: Error | null = null;
// A plain wrapper: vitest reports a rejected promise returned straight from a vi.fn as a test error.
vi.mock('@/data/sales-docs', () => ({
  sds: () => ({
    createProgressInvoice: async (id: string, input: ProgressInvoiceInput) => {
      if (failWith) throw failWith;
      return createProgressInvoice(id, input);
    },
  }),
}));

const LINES: EstimateProgressLine[] = [
  { index: 1, itemId: '1', description: 'Design', amount: 100000, invoicedToDate: 40000, remaining: 60000 },
  { index: 2, itemId: '2', description: 'Build', amount: 33333, invoicedToDate: 0, remaining: 33333 },
];

function renderForm(onClose = vi.fn()) {
  renderRoute(() => <ProgressForm estimateId="7" lines={LINES} untouched={false} onClose={onClose} />);
  return onClose;
}

const total = () => screen.getByText('Invoice total before discount and tax').nextElementSibling!;

describe('<ProgressForm />', () => {
  beforeEach(() => {
    createProgressInvoice.mockReset();
    failWith = null;
  });

  it('defaults to the remaining total and posts mode remaining', async () => {
    const user = userEvent.setup();
    createProgressInvoice.mockResolvedValue({ invoiceId: '42' });
    const onClose = renderForm();
    await waitFor(() => expect(total()).toHaveTextContent('$933.33'));
    await user.click(screen.getByRole('button', { name: 'Create invoice' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createProgressInvoice).toHaveBeenCalledWith(
      '7',
      expect.objectContaining({ body: { mode: 'remaining' } }),
    );
  });

  it('applies a percentage to every line, rounding each line to the cent', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(await screen.findByLabelText('Same percentage on every line'));
    await user.type(screen.getByLabelText('Percentage'), '40');
    // 40% of 1,000.00 = 400.00 and of 333.33 = 133.33 (133.332 rounded).
    expect(total()).toHaveTextContent('$533.33');
  });

  it('flags a custom amount above what is left on the line', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(await screen.findByLabelText('Enter an amount per line'));
    const line1 = screen.getByLabelText('Amount to invoice, line 1');
    await user.type(line1, '700');
    expect(line1).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Capped at 600.00')).toBeInTheDocument();
  });

  it('shows an engine rejection and stays open', async () => {
    const user = userEvent.setup();
    failWith = new Error('Over-invoiced');
    const onClose = renderForm();
    await user.click(await screen.findByRole('button', { name: 'Create invoice' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Over-invoiced');
    expect(onClose).not.toHaveBeenCalled();
  });
});
