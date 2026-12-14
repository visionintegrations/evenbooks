import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PurchaseOrderDetail, PurchaseOrderLine } from '@/data/types';
import { AddPurchaseOrdersDrawer, PickedPoRows } from './AddPurchaseOrdersDrawer';
import type { PickedPoLine } from './po-lines';

const line = (over: Partial<PurchaseOrderLine>): PurchaseOrderLine => ({
  id: '21',
  index: 1,
  lineType: 'item',
  accountId: null,
  itemId: 'p1',
  description: 'Widget',
  quantity: 10,
  rate: 5,
  amount: 5000,
  receivedQuantity: 6,
  receivedAmount: 3000,
  closed: false,
  received: false,
  remainingQty: 4,
  remainingAmount: 2000,
  classId: null,
  billable: false,
  billableCustomerId: null,
  ...over,
});

const ITEM = line({});
const FREIGHT = line({
  id: '22',
  index: 2,
  lineType: 'category',
  itemId: null,
  accountId: 'a1',
  description: 'Freight',
  quantity: 1,
  rate: 0,
  amount: 3000,
  receivedQuantity: 0,
  receivedAmount: 0,
  remainingQty: 0,
  remainingAmount: 3000,
});
const DONE = line({ id: '23', index: 3, description: 'Done already', received: true, remainingQty: 0 });

const PO: PurchaseOrderDetail = {
  id: '7',
  poNumber: '1001',
  vendorId: 'v1',
  vendorName: 'Sample Vendor',
  poDate: '2026-12-01',
  total: 8000,
  status: 'open',
  currencyCode: 'USD',
  shipToCustomerId: null,
  shippingAddress: '',
  shipVia: '',
  vendorMessage: '',
  memo: '',
  closedManually: false,
  locationId: null,
  lines: [ITEM, FREIGHT, DONE],
  linkedDocuments: [],
};

function renderDrawer(picked: PickedPoLine[] = [], onChange = vi.fn()) {
  render(
    <AddPurchaseOrdersDrawer
      open
      onOpenChange={() => {}}
      title="Add to bill"
      orders={[PO]}
      picked={picked}
      onChange={onChange}
    />,
  );
  return { dialog: screen.getByRole('dialog', { name: 'Add to bill' }), onChange };
}

describe('<AddPurchaseOrdersDrawer />', () => {
  it('lists the open lines with what remains to receive', () => {
    const { dialog } = renderDrawer();
    expect(within(dialog).getByText('Purchase order 1001')).toBeInTheDocument();
    expect(within(dialog).queryByText('Done already')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Quantity to receive, PO 1001 line 1')).toHaveValue('4');
    expect(within(dialog).getByLabelText('Amount to receive, PO 1001 line 2')).toHaveValue('30.00');
  });

  it('adds one line with an edited quantity', async () => {
    const user = userEvent.setup();
    const { dialog, onChange } = renderDrawer();
    const qty = within(dialog).getByLabelText('Quantity to receive, PO 1001 line 1');
    await user.clear(qty);
    await user.type(qty, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Add PO 1001 line 1' }));
    expect(onChange).toHaveBeenLastCalledWith([{ poId: '7', poNumber: '1001', line: ITEM, value: '2' }]);
  });

  it('refuses a zero quantity with a message', async () => {
    const user = userEvent.setup();
    const { dialog, onChange } = renderDrawer();
    const qty = within(dialog).getByLabelText('Quantity to receive, PO 1001 line 1');
    await user.clear(qty);
    await user.type(qty, '0');
    await user.click(within(dialog).getByRole('button', { name: 'Add PO 1001 line 1' }));
    expect(within(dialog).getByText('Enter a quantity above 0.')).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('"Add all" picks every open line at what remains', async () => {
    const user = userEvent.setup();
    const { dialog, onChange } = renderDrawer();
    await user.click(within(dialog).getByRole('button', { name: 'Add all of PO 1001' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { poId: '7', poNumber: '1001', line: ITEM, value: '4' },
      { poId: '7', poNumber: '1001', line: FREIGHT, value: '30.00' },
    ]);
  });

  it('shows picked lines as Remove and keeps their value', async () => {
    const user = userEvent.setup();
    const picked = [{ poId: '7', poNumber: '1001', line: ITEM, value: '2' }];
    const { dialog, onChange } = renderDrawer(picked);
    expect(within(dialog).getByLabelText('Quantity to receive, PO 1001 line 1')).toBeDisabled();
    expect(within(dialog).getByLabelText('Quantity to receive, PO 1001 line 1')).toHaveValue('2');
    await user.click(within(dialog).getByRole('button', { name: 'Remove PO 1001 line 1' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe('<PickedPoRows />', () => {
  it('shows each picked line with its amount and removes it', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(
      <PickedPoRows
        picked={[
          { poId: '7', poNumber: '1001', line: ITEM, value: '2' },
          { poId: '7', poNumber: '1001', line: FREIGHT, value: '12.5' },
        ]}
        onRemove={onRemove}
      />,
    );
    const table = screen.getByRole('table', { name: 'Lines from purchase orders' });
    expect(table).toHaveTextContent('Qty 2');
    expect(table).toHaveTextContent('$10.00');
    expect(table).toHaveTextContent('$12.50');
    await user.click(screen.getByRole('button', { name: 'Remove PO 1001 line 2' }));
    expect(onRemove).toHaveBeenCalledWith('22');
  });

  it('renders nothing without picked lines', () => {
    const { container } = render(<PickedPoRows picked={[]} onRemove={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
