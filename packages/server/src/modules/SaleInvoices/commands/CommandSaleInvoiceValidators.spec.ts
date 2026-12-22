import { SaleInvoice } from '../models/SaleInvoice';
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

describe('CommandSaleInvoiceValidators.validateInvoiceTotalCoversPayment', () => {
  const saved = {
    balance: 100,
    discount: 0,
    adjustment: 0,
    paymentAmount: 60,
    creditedAmount: 0,
    writtenoffAmount: null,
  };
  const validate = (invoice: object, oldInvoice: object = {}) =>
    CommandSaleInvoiceValidators.prototype.validateInvoiceTotalCoversPayment(
      { currencyCode: 'USD', ...invoice } as any,
      Object.assign(new SaleInvoice(), saved, oldInvoice),
    );

  it.each([
    ['fewer lines', { balance: 59.99 }],
    [
      'an amount discount',
      { balance: 100, discount: 40.01, discountType: 'amount' },
    ],
    [
      'a percentage discount',
      { balance: 100, discount: 41, discountType: 'percentage' },
    ],
    ['an adjustment', { balance: 100, adjustment: -40.01 }],
    ['negative tax', { balance: 100, taxAmountWithheld: -40.01 }],
    ['the saved adjustment', { balance: 100 }, { adjustment: -40.01 }],
    ['applied credits', { balance: 99.99 }, { creditedAmount: 40 }],
    ['a write-off', { balance: 99.99 }, { writtenoffAmount: 40 }],
    [
      'credits and a write-off without a payment',
      { balance: 49.99 },
      { paymentAmount: 0, creditedAmount: 30, writtenoffAmount: 20 },
    ],
    ['a total below zero', { balance: -0.01 }, { paymentAmount: 0 }],
  ])('refuses less than settled: %s', (_label, ...invoices) => {
    expect(() => validate(...(invoices as [object, object?]))).toThrow(
      expect.objectContaining({
        errorType: 'INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT',
      }),
    );
  });

  it.each([
    ['the exact paid amount', { balance: 100, adjustment: -40 }],
    [
      'the exact settled amount',
      { balance: 100 },
      { creditedAmount: 30, writtenoffAmount: 10 },
    ],
    ['tax above the lines', { balance: 55, taxAmountWithheld: 5 }],
    [
      'a removed adjustment',
      { balance: 60, adjustment: 0 },
      { adjustment: -5 },
    ],
    ['float noise', { balance: 1.1 + 2.2 }, { paymentAmount: 3.3 }],
    ['float noise below', { balance: 3317.2 - 3280 }, { paymentAmount: 37.2 }],
    ['an unpaid zero total', { balance: 0 }, { paymentAmount: 0 }],
  ])('accepts %s', (_label, ...invoices) => {
    expect(() => validate(...(invoices as [object, object?]))).not.toThrow();
  });
});
