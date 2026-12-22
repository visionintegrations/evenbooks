import { CommandSaleInvoiceValidators } from './CommandSaleInvoiceValidators.service';

describe('CommandSaleInvoiceValidators.validateInvoiceTotalNotNegative', () => {
  const validate = (invoice: Record<string, unknown>) =>
    CommandSaleInvoiceValidators.prototype.validateInvoiceTotalNotNegative(
      invoice as any,
    );

  it.each([
    ['negative lines above the others', { balance: -0.01 }],
    ['an adjustment above the lines', { balance: 100, adjustment: -100.01 }],
    [
      'a discount above the lines',
      { balance: 100, discount: 150, discountType: 'amount' },
    ],
    ['negative tax above the lines', { balance: 5, taxAmountWithheld: -6 }],
  ])('refuses a total below zero: %s', (_label, invoice) => {
    expect(() => validate(invoice)).toThrow(
      expect.objectContaining({
        errorType: 'INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT',
      }),
    );
  });

  it.each([
    ['zero', { balance: 0 }],
    ['float noise around zero', { balance: 0.3 - (0.1 + 0.2) }],
    ['a full discount', { balance: 100, discount: 100 }],
    ['negative lines covered by tax', { balance: -5, taxAmountWithheld: 6 }],
  ])('accepts %s', (_label, invoice) => {
    expect(() => validate(invoice)).not.toThrow();
  });
});
