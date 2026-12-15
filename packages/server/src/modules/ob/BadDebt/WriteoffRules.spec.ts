import { invoiceEditRefusal, writeoffRefusal } from './WriteoffRules';

const invoice = (over: Partial<Record<string, unknown>> = {}) => ({
  invoiceDate: '2026-03-01',
  isDelivered: true,
  dueAmount: 120,
  ...over,
});
const expense = { id: 9, accountType: 'expense', active: true };

describe('writeoffRefusal (G22)', () => {
  it('accepts an open delivered invoice and an expense account', () => {
    expect(writeoffRefusal(invoice(), '2026-03-15', expense)).toBeNull();
    expect(
      writeoffRefusal(invoice(), '2026-03-01', {
        ...expense,
        accountType: 'other-expense',
      }),
    ).toBeNull();
  });

  it('refuses a draft invoice', () => {
    expect(
      writeoffRefusal(invoice({ isDelivered: false }), '2026-03-15', expense),
    ).toBe('WRITEOFF_INVOICE_NOT_DELIVERED');
  });

  it('refuses an invoice with no open balance', () => {
    expect(
      writeoffRefusal(invoice({ dueAmount: 0 }), '2026-03-15', expense),
    ).toBe('WRITEOFF_NO_OPEN_BALANCE');
  });

  it('refuses a date before the invoice date', () => {
    expect(writeoffRefusal(invoice(), '2026-02-28', expense)).toBe(
      'WRITEOFF_DATE_BEFORE_INVOICE',
    );
  });

  it('refuses a missing, inactive or non-expense account', () => {
    expect(writeoffRefusal(invoice(), '2026-03-15', undefined)).toBe(
      'WRITEOFF_ACCOUNT_NOT_FOUND',
    );
    expect(
      writeoffRefusal(invoice(), '2026-03-15', { ...expense, active: false }),
    ).toBe('WRITEOFF_ACCOUNT_INACTIVE');
    expect(
      writeoffRefusal(invoice(), '2026-03-15', {
        ...expense,
        accountType: 'accounts-receivable',
      }),
    ).toBe('WRITEOFF_ACCOUNT_NOT_EXPENSE');
  });
});

describe('invoiceEditRefusal (G22)', () => {
  it('refuses to edit a written-off invoice', () => {
    expect(invoiceEditRefusal({ writtenoffAt: new Date('2026-03-15') })).toBe(
      'WRITEOFF_INVOICE_EDIT_REFUSED',
    );
  });

  it('allows an invoice that is not (or no longer) written off', () => {
    expect(invoiceEditRefusal({ writtenoffAt: null })).toBeNull();
    expect(invoiceEditRefusal({})).toBeNull();
    expect(invoiceEditRefusal(undefined)).toBeNull();
  });
});
