import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DelayedTxn } from '@/data/sales-docs';
import { AddToInvoiceDrawer, PickedDelayedRows } from './AddToInvoiceDrawer';

const txn = (over: Partial<DelayedTxn>): DelayedTxn => ({
  id: '1',
  type: 'charge',
  customerId: 'c1',
  date: '2026-12-01',
  number: 'DC-1',
  memo: '',
  total: 5000,
  status: 'open',
  invoiceId: null,
  lines: [{ productId: 'p1', description: 'Site visit', qty: 1, rate: 50, amount: 5000 }],
  ...over,
});

const CHARGE = txn({});
const CREDIT = txn({
  id: '2',
  type: 'credit',
  number: 'DR-1',
  total: 1250,
  lines: [{ productId: 'p2', description: 'Goodwill', qty: 1, rate: 12.5, amount: 1250 }],
});

describe('<AddToInvoiceDrawer />', () => {
  it('lists open charges and credits (credits negative) and toggles them', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <AddToInvoiceDrawer
        open
        onOpenChange={() => {}}
        available={[CHARGE, CREDIT]}
        picked={[]}
        onChange={onChange}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Add to invoice' });
    const charge = within(dialog).getByText('Delayed charge DC-1').closest('li')!;
    const credit = within(dialog).getByText('Delayed credit DR-1').closest('li')!;
    expect(charge).toHaveTextContent('$50.00');
    expect(credit).toHaveTextContent('-$12.50');

    await user.click(within(credit).getByRole('button', { name: 'Add' }));
    expect(onChange).toHaveBeenLastCalledWith([CREDIT]);

    rerender(
      <AddToInvoiceDrawer
        open
        onOpenChange={() => {}}
        available={[CHARGE, CREDIT]}
        picked={[CREDIT]}
        onChange={onChange}
      />,
    );
    await user.click(within(credit).getByRole('button', { name: 'Remove' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe('<PickedDelayedRows />', () => {
  it('shows each picked line read-only with credits negative, and removes by transaction', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(<PickedDelayedRows picked={[CHARGE, CREDIT]} onRemove={onRemove} />);
    const rows = within(screen.getByRole('table', { name: /delayed charges and credits/i })).getAllByRole(
      'row',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Site visit');
    expect(rows[1]).toHaveTextContent('Goodwill');
    expect(rows[1]).toHaveTextContent('-$12.50');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(rows[1]!).getByRole('button', { name: 'Remove' }));
    expect(onRemove).toHaveBeenCalledWith('2');
  });

  it('renders nothing when nothing is picked', () => {
    const { container } = render(<PickedDelayedRows picked={[]} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
