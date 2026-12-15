import { VendorCreditAppliedBillTransformer } from './VendorCreditAppliedBillTransformer';

const buildAppliedBill = () =>
  ({
    id: 1,
    amount: 25,
    billId: 7,
    vendorCreditId: 3,
    bill: {
      id: 7,
      billNumber: 'BILL-0042',
      referenceNo: 'REF-9',
      billDate: '2026-01-15',
    },
    vendorCredit: {
      id: 3,
      vendorCreditNumber: 'VC-0001',
      vendorCreditDate: '2026-01-20',
      currencyCode: 'USD',
    },
  }) as any;

describe('VendorCreditAppliedBillTransformer', () => {
  let transformer: VendorCreditAppliedBillTransformer;

  beforeEach(() => {
    transformer = new VendorCreditAppliedBillTransformer();
    transformer.setContext({
      organization: { baseCurrency: 'USD' },
      exportAls: { isExport: false },
    });
  });

  it('returns the bill number of the applied bill', () => {
    const [applied] = transformer.work([buildAppliedBill()]);

    expect(applied.billNumber).toBe('BILL-0042');
    expect(applied.billReferenceNo).toBe('REF-9');
    expect(applied.vendorCreditNumber).toBe('VC-0001');
    expect(applied.bill).toBeUndefined();
  });
});
