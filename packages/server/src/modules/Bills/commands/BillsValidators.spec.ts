import { Bill } from '../models/Bill';
import { BillsValidators } from './BillsValidators.service';

describe('BillsValidators.validateBillNumberExists', () => {
  const build = (found: unknown[] = []) => {
    const query: any = {
      where: jest.fn().mockReturnThis(),
      onBuild: jest.fn().mockResolvedValue(found),
    };
    const billModel = () => ({ query: jest.fn(() => query) });
    const validators = new BillsValidators(
      billModel as any,
      null as any,
      null as any,
      null as any,
    );
    return { validators, query };
  };

  it('should compare the number as text when it arrives as a number', async () => {
    const { validators, query } = build();

    await validators.validateBillNumberExists(1, 1001 as any);

    expect(query.where).toHaveBeenCalledWith('bill_number', '1001');
  });
});

describe('BillsValidators.validateBillTotalNotNegative', () => {
  const validate = (bill: Record<string, unknown>) =>
    BillsValidators.prototype.validateBillTotalNotNegative(bill as any);

  it.each([
    ['negative lines above the others', { amount: -50 }],
    ['an adjustment above the lines', { amount: 100, adjustment: -100.01 }],
    [
      'a discount above the lines',
      { amount: 100, discount: 150, discountType: 'amount' },
    ],
    ['negative tax above the lines', { amount: 5, taxAmountWithheld: -6 }],
  ])('refuses a total below zero: %s', (_label, bill) => {
    expect(() => validate(bill)).toThrow(
      expect.objectContaining({ errorType: 'BILL_TOTAL_NEGATIVE' }),
    );
  });

  it.each([
    ['a positive total', { amount: 100, discount: 10 }],
    ['a zero total', { amount: 0 }],
    ['float noise around zero', { amount: 0.1 + 0.2 - 0.3 - 1e-12 }],
    ['tax that lifts the total to zero', { amount: -5, taxAmountWithheld: 5 }],
    [
      'tax already inside the lines',
      { amount: 5, taxAmountWithheld: -6, isInclusiveTax: true },
    ],
  ])('accepts %s', (_label, bill) => {
    expect(() => validate(bill)).not.toThrow();
  });
});

describe('BillsValidators.validateBillAmountBiggerPaidAmount', () => {
  const validate = (bill: object, paid: number, credited = 0) =>
    new (BillsValidators as any)().validateBillAmountBiggerPaidAmount(
      { amount: 100, currencyCode: 'USD', ...bill },
      Object.assign(new Bill(), {
        paymentAmount: paid,
        creditedAmount: credited,
      }),
    );
  const refusal = expect.objectContaining({
    errorType: 'BILL_AMOUNT_SMALLER_THAN_PAID_AMOUNT',
  });

  it('compares the total with its tax, discount and adjustment', () => {
    expect(() => validate({ taxAmountWithheld: 10 }, 110)).not.toThrow();
    expect(() => validate({ taxAmountWithheld: 10 }, 110.01)).toThrow(refusal);
    expect(() =>
      validate({ discount: 20, discountType: 'amount' }, 80.01),
    ).toThrow(refusal);
    expect(() => validate({ adjustment: -20 }, 80)).not.toThrow();
  });

  it('counts the applied vendor credits as settled', () => {
    expect(() => validate({}, 0, 100)).not.toThrow();
    expect(() => validate({}, 0, 100.01)).toThrow(refusal);
    expect(() => validate({}, 60, 40)).not.toThrow();
    expect(() => validate({}, 60, 40.01)).toThrow(refusal);
  });

  it('keeps the saved discount and adjustment the edit does not send', () => {
    const edit = (bill: object, saved: object, credited: number) =>
      new (BillsValidators as any)().validateBillAmountBiggerPaidAmount(
        { currencyCode: 'USD', ...bill },
        Object.assign(new Bill(), {
          amount: 100,
          paymentAmount: 0,
          creditedAmount: credited,
          ...saved,
        }),
      );
    const adjusted = { adjustment: -20 };
    const discounted = { discount: 10, discountType: 'percentage' };

    expect(() => edit({ amount: 50 }, adjusted, 30.01)).toThrow(refusal);
    expect(() => edit({ amount: 50 }, adjusted, 30)).not.toThrow();
    expect(() => edit({ amount: 50 }, discounted, 45.01)).toThrow(refusal);
    expect(() => edit({ amount: 50 }, discounted, 45)).not.toThrow();
    // A sent value, also zero, replaces the saved one.
    expect(() =>
      edit({ amount: 50, adjustment: 0 }, adjusted, 50),
    ).not.toThrow();
  });

  it('refuses a total the saved adjustment takes below zero', () => {
    const saved = Object.assign(new Bill(), { amount: 100, adjustment: -20 });
    const validate = (amount: number) =>
      new (BillsValidators as any)().validateBillTotalNotNegative(
        { amount },
        saved,
      );
    expect(() => validate(19.99)).toThrow(
      expect.objectContaining({ errorType: 'BILL_TOTAL_NEGATIVE' }),
    );
    expect(() => validate(20)).not.toThrow();
  });

  it('ignores float noise', () => {
    expect(() => validate({ amount: 0.3 }, 0.1 + 0.2)).not.toThrow();
    expect(() => validate({ amount: 0.3 }, 0.1, 0.2)).not.toThrow();
  });
});
