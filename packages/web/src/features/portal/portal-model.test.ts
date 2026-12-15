import { describe, expect, it } from 'vitest';
import {
  addMonthsIso,
  centsToDecimal,
  defaultStatementRange,
  formatOrgAddress,
  paymentRefFrom,
  portalView,
  publicMoney,
  statementRangeError,
  validatePayAmount,
  type PortalSummary,
} from './portal-model';

describe('validatePayAmount', () => {
  it('accepts the balance and returns a two-decimal string', () => {
    expect(validatePayAmount('200', 200, false)).toEqual({ ok: true, amount: '200.00' });
    expect(validatePayAmount('1,250.5', 1250.5, false)).toEqual({ ok: true, amount: '1250.50' });
  });

  it('accepts a part payment only when allowed', () => {
    expect(validatePayAmount('50.25', 200, true)).toEqual({ ok: true, amount: '50.25' });
    expect(validatePayAmount('50', 200, false)).toEqual({
      ok: false,
      error: 'This invoice must be paid in full.',
    });
  });

  it.each([
    ['0', 'greater than zero'],
    ['-5', 'at most two decimals'],
    ['12.345', 'at most two decimals'],
    ['abc', 'at most two decimals'],
    ['', 'at most two decimals'],
    ['200.01', 'more than the balance'],
  ])('rejects %j', (text, msg) => {
    const r = validatePayAmount(text, 200, true);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(msg);
  });

  it('compares in cents, not floats', () => {
    expect(validatePayAmount('0.3', 0.3, false)).toEqual({ ok: true, amount: '0.30' });
    expect(centsToDecimal(5)).toBe('0.05');
  });
});

describe('statement range', () => {
  it('defaults to the last 3 months', () => {
    expect(defaultStatementRange('2026-12-13')).toEqual({ from: '2026-09-13', to: '2026-12-13' });
  });

  it('clamps month ends', () => {
    expect(addMonthsIso('2026-05-31', -3)).toBe('2026-02-28');
    expect(addMonthsIso('2024-01-31', 1)).toBe('2024-02-29');
  });

  it('allows up to 24 months and refuses inverted or longer ranges', () => {
    expect(statementRangeError('2024-12-13', '2026-12-13')).toBeNull();
    expect(statementRangeError('2024-12-12', '2026-12-13')).toContain('24 months');
    expect(statementRangeError('2026-12-14', '2026-12-13')).toContain('on or before');
    expect(statementRangeError('', '2026-12-13')).toBe('Enter both dates.');
    expect(statementRangeError('2026-02-30', '2026-12-13')).toBe('Enter both dates.');
  });
});

describe('formatting', () => {
  it('formats money in the document currency', () => {
    expect(publicMoney(1234.5, 'USD')).toBe('$1,234.50');
    expect(publicMoney('10', 'EUR')).toBe('€10.00');
    expect(publicMoney(null)).toBe('$0.00');
  });

  it('formats an address string or parts', () => {
    expect(formatOrgAddress(null)).toBe('');
    expect(formatOrgAddress(' 1 Main St ')).toBe('1 Main St');
    expect(
      formatOrgAddress({
        address1: '1 Main St',
        city: 'Springfield',
        stateProvince: 'IL',
        postalCode: '62701',
      }),
    ).toBe('1 Main St\nSpringfield IL 62701');
  });

  it('keeps the address lines as plain text', () => {
    expect(formatOrgAddress(`O'Brien & Co\n 1 "Main" St \n\nSpringfield\n`)).toBe(
      `O'Brien & Co\n1 "Main" St\nSpringfield`,
    );
  });

  it('reads ?payment= whether it parsed as a string or a number', () => {
    expect(paymentRefFrom({ payment: 'pi_abc' })).toBe('pi_abc');
    expect(paymentRefFrom({ payment: 123 })).toBe('123');
    expect(paymentRefFrom({})).toBeNull();
  });
});

describe('portalView', () => {
  const summary: PortalSummary = {
    organization: { name: 'Sample Co', logoUri: null, address: '1 Main St' },
    customer: { name: 'A Customer' },
    currencyCode: 'USD',
    openBalance: 300,
    overdueBalance: 100,
    openInvoices: [
      {
        id: 1,
        invoiceNo: 'INV-1',
        invoiceDate: '2026-10-01',
        dueDate: '2026-10-31',
        total: 100,
        balanceDue: 100,
        status: 'overdue',
      },
      {
        id: 2,
        invoiceNo: 'INV-2',
        invoiceDate: '2026-12-01',
        dueDate: '2026-12-31',
        total: 250,
        balanceDue: 200,
        status: 'open',
      },
    ],
    paidInvoices: [
      {
        id: 3,
        invoiceNo: 'INV-0',
        invoiceDate: '2026-06-01',
        dueDate: '2026-06-30',
        total: 50,
        balanceDue: 0,
        status: 'paid',
      },
    ],
    estimates: [
      {
        id: 9,
        estimateNumber: 'EST-1',
        estimateDate: '2026-12-01',
        expirationDate: '2026-12-31',
        total: 75,
        status: 'rejected',
        canRespond: false,
      },
    ],
  };

  it('maps balances, rows and labels', () => {
    const v = portalView(summary);
    expect(v.orgName).toBe('Sample Co');
    expect(v.customerName).toBe('A Customer');
    expect(v.openBalance).toBe('$300.00');
    expect(v.overdueBalance).toBe('$100.00');
    expect(v.hasOverdue).toBe(true);
    expect(v.open.map((i) => [i.invoiceNo, i.balanceText, i.statusLabel, i.overdue])).toEqual([
      ['INV-1', '$100.00', 'Overdue', true],
      ['INV-2', '$200.00', 'Open', false],
    ]);
    expect(v.paid[0]!.totalText).toBe('$50.00');
    expect(v.estimates[0]!.statusLabel).toBe('Declined');
  });

  it('has no overdue flag at zero', () => {
    expect(portalView({ ...summary, overdueBalance: 0 }).hasOverdue).toBe(false);
  });
});
