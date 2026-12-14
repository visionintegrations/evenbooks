import { CustomFieldValuesSubscriber } from './CustomFieldValues.subscriber';

describe('M7.4a custom field values: record deletion', () => {
  const make = () => {
    const fields = { deleteValuesFor: jest.fn().mockResolvedValue(1) };
    return { fields, sub: new CustomFieldValuesSubscriber(fields as any) };
  };

  it.each([
    ['customer', 'Customer', { customerId: 4 }],
    ['vendor', 'Vendor', { vendorId: 4 }],
    ['item', 'Item', { itemId: 4 }],
    ['invoice', 'SaleInvoice', { saleInvoiceId: 4 }],
    ['estimate', 'SaleEstimate', { saleEstimateId: 4 }],
    ['receipt', 'SaleReceipt', { saleReceiptId: 4 }],
    ['creditNote', 'CreditNote', { creditNoteId: 4 }],
    ['bill', 'Bill', { billId: 4 }],
    ['expense', 'Expense', { expenseId: 4 }],
    ['vendorCredit', 'VendorCredit', { vendorCreditId: 4 }],
  ])(
    '%s deletion removes its values in the same transaction',
    async (method, type, payload) => {
      const { fields, sub } = make();
      const trx = {};
      await (sub as any)[method]({ ...payload, trx });
      expect(fields.deleteValuesFor).toHaveBeenCalledWith(type, 4, trx);
    },
  );

  it('ignores a payload without an id', async () => {
    const { fields, sub } = make();
    await sub.bill({ trx: {} });
    expect(fields.deleteValuesFor).not.toHaveBeenCalled();
  });
});
