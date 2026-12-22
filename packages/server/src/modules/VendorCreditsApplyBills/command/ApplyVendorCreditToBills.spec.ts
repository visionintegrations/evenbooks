import { ApplyVendorCreditToBillsService } from './ApplyVendorCreditToBills.service';

describe('ApplyVendorCreditToBillsService.validateBillsRemainingAmount', () => {
  const bills = [
    { id: 1, dueAmount: 100, currencyCode: 'USD' },
    { id: 2, dueAmount: 80, currencyCode: 'USD' },
  ];
  const validate = (...entries: [billId: number, amount: number][]) =>
    new (ApplyVendorCreditToBillsService as any)().validateBillsRemainingAmount(
      bills,
      entries.map(([billId, amount]) => ({ billId, amount })),
    );
  const refusal = expect.objectContaining({
    errorType: 'BILLS_HAS_NO_REMAINING_AMOUNT',
  });

  it('compares each bill with its own part, not the whole credit', () => {
    expect(() => validate([1, 100], [2, 80])).not.toThrow();
  });

  it('refuses one cent over on any bill', () => {
    expect(() => validate([1, 100], [2, 80.01])).toThrow(refusal);
    expect(() => validate([1, 100.01], [2, 1])).toThrow(refusal);
  });

  it('sums the parts of the same bill', () => {
    expect(() => validate([1, 60], [2, 80], [1, 40])).not.toThrow();
    expect(() => validate([1, 60], [2, 1], [1, 40.01])).toThrow(refusal);
  });
});
