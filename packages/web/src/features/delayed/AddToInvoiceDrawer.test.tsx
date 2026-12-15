import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DelayedTxn } from '@/data/sales-docs';
import type { BillableCharge } from '@/data/types';
import { AddToInvoiceDrawer, PickedChargeRows, PickedDelayedRows } from './AddToInvoiceDrawer';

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

const CHARGE_A: BillableCharge = {
  id: '5',
  sourceType: 'expense',
  sourceId: '12',
  sourceLineIndex: 1,
  sourceDate: '2026-12-02',
  sourceNumber: 'R-9',
  projectId: null,
  customerId: 'c1',
  description: 'Materials',
  cost: 20000,
  currencyCode: 'USD',
  status: 'unbilled',
  markupPercent: null,
  markupAmount: 0,
  invoiceId: null,
};

describe('<AddToInvoiceDrawer /> billable expenses (M7-3b)', () => {
  const renderDrawer = (over: Partial<React.ComponentProps<typeof AddToInvoiceDrawer>> = {}) =>
    render(
      <AddToInvoiceDrawer
        open
        onOpenChange={() => {}}
        available={[]}
        picked={[]}
        onChange={() => {}}
        charges={[CHARGE_A]}
        pickedCharges={[]}
        onChargesChange={() => {}}
        defaultMarkupPercent={10}
        {...over}
      />,
    );

  it('lists unbilled charges with date, source, description, cost, markup % and amount', () => {
    renderDrawer();
    const table = screen.getByRole('table', { name: 'Billable expenses' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Date', 'Source', 'Description', 'Cost', 'Markup %', 'Amount', 'Add']);
    const row = within(table).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('Expense R-9');
    expect(row).toHaveTextContent('Materials');
    expect(row).toHaveTextContent('$200.00');
    expect(within(row).getByRole('textbox', { name: 'Markup %, Expense R-9' })).toHaveValue('10');
    expect(row).toHaveTextContent('$220.00');
  });

  it('edits the markup before adding and recomputes the amount', async () => {
    const user = userEvent.setup();
    const onChargesChange = vi.fn();
    renderDrawer({ onChargesChange });
    const input = screen.getByRole('textbox', { name: 'Markup %, Expense R-9' });
    await user.clear(input);
    await user.type(input, '12.5');
    const row = screen.getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('$225.00');
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    expect(onChargesChange).toHaveBeenLastCalledWith([{ charge: CHARGE_A, markupMilli: 12500 }]);
  });

  it('refuses a markup outside 0-1000 %', async () => {
    const user = userEvent.setup();
    const onChargesChange = vi.fn();
    renderDrawer({ onChargesChange });
    const input = screen.getByRole('textbox', { name: 'Markup %, Expense R-9' });
    await user.clear(input);
    await user.type(input, '1001');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onChargesChange).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a markup from 0 to 1000 %.')).toBeInTheDocument();
  });

  it('removes a picked charge; its markup is locked while picked', async () => {
    const user = userEvent.setup();
    const onChargesChange = vi.fn();
    renderDrawer({ onChargesChange, pickedCharges: [{ charge: CHARGE_A, markupMilli: 5000 }] });
    const input = screen.getByRole('textbox', { name: 'Markup %, Expense R-9' });
    expect(input).toHaveValue('5');
    expect(input).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onChargesChange).toHaveBeenLastCalledWith([]);
  });

  it('hides the section when there are no charges', () => {
    renderDrawer({ charges: [] });
    expect(screen.queryByRole('table', { name: 'Billable expenses' })).not.toBeInTheDocument();
  });
});

describe('<PickedChargeRows />', () => {
  it('shows picked charges read-only with cost + markup and removes by id', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(<PickedChargeRows picked={[{ charge: CHARGE_A, markupMilli: 10000 }]} onRemove={onRemove} />);
    const rows = within(screen.getByRole('table', { name: 'Added billable expenses' })).getAllByRole('row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Expense R-9');
    expect(rows[0]).toHaveTextContent('Materials');
    expect(rows[0]).toHaveTextContent('10% markup');
    expect(rows[0]).toHaveTextContent('$220.00');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onRemove).toHaveBeenCalledWith('5');
  });

  it('renders nothing when nothing is picked', () => {
    const { container } = render(<PickedChargeRows picked={[]} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('<AddToInvoiceDrawer /> mileage trips (M7-3d-c)', () => {
  const trip: BillableCharge = {
    id: 't1',
    sourceType: 'trip',
    sourceId: 'tr1',
    sourceLineIndex: 1,
    sourceDate: '2025-02-03',
    sourceNumber: null,
    projectId: null,
    customerId: 'c1',
    description: 'Mileage 2025-02-03: 120 mi at 0.80/mi, Site visit',
    cost: 9600,
    currencyCode: 'USD',
    status: 'unbilled',
    markupPercent: null,
    markupAmount: 0,
    invoiceId: null,
  };

  it('lists a trip charge at its cost with no markup field and adds it at 0 %', async () => {
    const user = userEvent.setup();
    const onChargesChange = vi.fn();
    render(
      <AddToInvoiceDrawer
        open
        onOpenChange={() => {}}
        available={[]}
        picked={[]}
        onChange={() => {}}
        charges={[trip]}
        pickedCharges={[]}
        onChargesChange={onChargesChange}
        defaultMarkupPercent={10}
      />,
    );
    const table = screen.getByRole('table', { name: 'Billable expenses' });
    const row = within(table)
      .getByText(/120 mi at 0.80\/mi/)
      .closest('tr')!;
    expect(row).toHaveTextContent('Mileage');
    expect(row).toHaveTextContent('None');
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(row).getAllByText('$96.00')).toHaveLength(2); // cost and amount
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    expect(onChargesChange).toHaveBeenLastCalledWith([{ charge: trip, markupMilli: 0 }]);
  });

  it('shows a picked trip as billed at the mileage rate', () => {
    render(<PickedChargeRows picked={[{ charge: trip, markupMilli: 0 }]} onRemove={() => {}} />);
    expect(screen.getByRole('table', { name: 'Added billable expenses' })).toHaveTextContent('Mileage rate');
  });
});
