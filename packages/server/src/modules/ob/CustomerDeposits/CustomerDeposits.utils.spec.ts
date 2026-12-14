import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
  CUSTOMER_DEPOSIT_REFERENCE,
  CUSTOMER_DEPOSIT_REFUND_REFERENCE,
  CustomerDepositError,
  buildAllocationEntries,
  buildReceiptEntries,
  summarizeDeposit,
  validateApplications,
  validateDepositAmount,
  validateRefund,
  MAX_DEPOSIT_AMOUNT,
  isUsableLiabilityAccount,
  pickInvoiceArAccounts,
  withNamedLock,
  isLockConflictError,
  withLockConflictRetry,
} from './CustomerDeposits.utils';
import { isBalanced, reverseEntries } from '../BankDeposits/BankDeposits.utils';

const UF = 10;
const CD = 20;
const AR = 30;
const CHECKING = 40;
const normals = {
  [UF]: 'debit',
  [CD]: 'credit',
  [AR]: 'debit',
  [CHECKING]: 'debit',
};

const deposit = {
  id: 7,
  customerId: 5,
  depositDate: '2026-12-01',
  depositAccountId: UF,
  liabilityAccountId: CD,
  amount: 1000,
  currencyCode: 'USD',
  referenceNo: 'RET-1',
  userId: 1,
  branchId: null,
};

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType || e.code || e.message;
  }
  return null;
};

describe('B1 customer deposit GL', () => {
  it('receipt: Dr deposit account / Cr liability with the customer as contact', () => {
    const entries = buildReceiptEntries(deposit, normals);
    expect(entries).toHaveLength(2);
    const [dr, cr] = entries;
    expect(dr).toMatchObject({ accountId: UF, debit: 1000, credit: 0 });
    expect(cr).toMatchObject({
      accountId: CD,
      debit: 0,
      credit: 1000,
      contactId: 5,
      accountNormal: 'credit',
    });
    expect(
      entries.every((e) => e.transactionType === CUSTOMER_DEPOSIT_REFERENCE),
    ).toBe(true);
    expect(entries.every((e) => e.transactionId === 7)).toBe(true);
    expect(isBalanced(entries)).toBe(true);
  });

  it('application: Dr liability / Cr A/R, both with the customer as contact', () => {
    const entries = buildAllocationEntries(
      {
        id: 3,
        type: 'invoice',
        invoiceId: 99,
        date: '2026-12-05',
        amount: 600.125,
      },
      deposit,
      AR,
      normals,
    );
    expect(
      entries.map((e) => [e.accountId, e.debit, e.credit, e.contactId]),
    ).toEqual([
      [CD, 600.125, 0, 5],
      [AR, 0, 600.125, 5],
    ]);
    expect(entries[0].transactionType).toBe(
      CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
    );
    expect(entries[0].transactionId).toBe(3);
    expect(entries[0].date).toBe('2026-12-05');
    expect(isBalanced(entries)).toBe(true);
  });

  it('refund: Dr liability / Cr the bank account', () => {
    const entries = buildAllocationEntries(
      {
        id: 4,
        type: 'refund',
        accountId: CHECKING,
        date: '2026-12-09',
        amount: 200,
      },
      deposit,
      AR,
      normals,
    );
    expect(entries.map((e) => [e.accountId, e.debit, e.credit])).toEqual([
      [CD, 200, 0],
      [CHECKING, 0, 200],
    ]);
    expect(entries[0].transactionType).toBe(CUSTOMER_DEPOSIT_REFUND_REFERENCE);
  });

  it('void reverses every row and still balances', () => {
    const entries = reverseEntries(buildReceiptEntries(deposit, normals));
    expect(entries.map((e) => [e.accountId, e.debit, e.credit])).toEqual([
      [UF, 0, 1000],
      [CD, 1000, 0],
    ]);
    expect(entries.every((e) => e.note === 'Voided')).toBe(true);
    expect(isBalanced(entries)).toBe(true);
  });
});

describe('B1 remaining and status', () => {
  it('open when nothing is allocated', () => {
    expect(summarizeDeposit(deposit, [])).toEqual({
      applied: 0,
      refunded: 0,
      remaining: 1000,
      status: 'open',
    });
  });

  it('ignores voided allocations and sums in milli-units', () => {
    const s = summarizeDeposit(deposit, [
      { type: 'invoice', amount: 100.1, voidedAt: null },
      { type: 'invoice', amount: 200.2, voidedAt: null },
      { type: 'invoice', amount: 500, voidedAt: '2026-12-02' },
      { type: 'refund', amount: 0.3, voidedAt: null },
    ]);
    expect(s).toEqual({
      applied: 300.3,
      refunded: 0.3,
      remaining: 699.4,
      status: 'partially_applied',
    });
  });

  it('closed at zero remaining, voided wins', () => {
    expect(
      summarizeDeposit(deposit, [
        { type: 'invoice', amount: 1000, voidedAt: null },
      ]).status,
    ).toBe('closed');
    expect(
      summarizeDeposit({ ...deposit, voidedAt: '2026-12-03' }, []).status,
    ).toBe('voided');
  });
});

describe('B1 validation', () => {
  it('deposit amount must be positive with at most 3 decimals', () => {
    expect(codeOf(() => validateDepositAmount(0))).toBe(
      CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
    );
    expect(codeOf(() => validateDepositAmount(-5))).toBe(
      CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
    );
    expect(codeOf(() => validateDepositAmount(1.0001))).toBe(
      CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
    );
    expect(codeOf(() => validateDepositAmount(12.345))).toBeNull();
  });

  const invoice = {
    id: 99,
    customerId: 5,
    currencyCode: 'USD',
    invoiceDate: '2026-12-04',
    dueAmount: 1500,
    isDelivered: true,
  };
  const base = {
    deposit,
    remaining: 1000,
    date: '2026-12-05',
    baseCurrency: 'USD',
    invoices: { 99: invoice },
  };

  it('accepts an application within remaining and due', () => {
    expect(
      validateApplications({
        ...base,
        entries: [{ invoiceId: 99, amount: 1000 }],
      }),
    ).toEqual(1000);
  });

  it('rejects more than the remaining retainer', () => {
    expect(
      codeOf(() =>
        validateApplications({
          ...base,
          entries: [
            { invoiceId: 99, amount: 600 },
            { invoiceId: 99, amount: 400.001 },
          ],
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_REMAINING);
  });

  it('rejects more than the invoice due (summed per invoice)', () => {
    expect(
      codeOf(() =>
        validateApplications({
          ...base,
          remaining: 5000,
          entries: [
            { invoiceId: 99, amount: 1000 },
            { invoiceId: 99, amount: 500.01 },
          ],
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE);
  });

  it('rejects invoices of another customer, drafts, other currencies or missing', () => {
    const bad = (inv: any) =>
      codeOf(() =>
        validateApplications({
          ...base,
          invoices: inv ? { 99: inv } : {},
          entries: [{ invoiceId: 99, amount: 1 }],
        }),
      );
    const code = CustomerDepositError.CUSTOMER_DEPOSIT_INVOICE_INVALID;
    expect(bad(null)).toBe(code);
    expect(bad({ ...invoice, customerId: 6 })).toBe(code);
    expect(bad({ ...invoice, isDelivered: false })).toBe(code);
    expect(bad({ ...invoice, currencyCode: 'EUR' })).toBe(code);
  });

  it('rejects zero amounts and dates before the deposit or the invoice', () => {
    expect(
      codeOf(() =>
        validateApplications({
          ...base,
          entries: [{ invoiceId: 99, amount: 0 }],
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID);
    expect(
      codeOf(() =>
        validateApplications({
          ...base,
          date: '2026-11-30',
          entries: [{ invoiceId: 99, amount: 1 }],
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID);
    expect(
      codeOf(() =>
        validateApplications({
          ...base,
          date: '2026-12-03',
          entries: [{ invoiceId: 99, amount: 1 }],
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID);
  });

  it('refund within remaining, dated on or after the deposit', () => {
    expect(
      validateRefund({
        deposit,
        remaining: 200,
        amount: 200,
        date: '2026-12-01',
      }),
    ).toBe(200);
    expect(
      codeOf(() =>
        validateRefund({
          deposit,
          remaining: 200,
          amount: 200.001,
          date: '2026-12-09',
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_REMAINING);
    expect(
      codeOf(() =>
        validateRefund({
          deposit,
          remaining: 200,
          amount: 10,
          date: '2026-11-01',
        }),
      ),
    ).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID);
  });
});

describe('review follow-ups', () => {
  it('rejects amounts past DECIMAL(13,3) with CUSTOMER_DEPOSIT_AMOUNT_INVALID', () => {
    expect(validateDepositAmount(MAX_DEPOSIT_AMOUNT)).toBe(9_999_999_999_999);
    expect(() => validateDepositAmount(10_000_000_000)).toThrow(
      expect.objectContaining({
        errorType: CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
      }),
    );
    expect(() => validateDepositAmount(1e20)).toThrow();
  });

  it('only an active Other Current Liability is a usable default account', () => {
    const ok = { active: true, accountType: 'other-current-liability' };
    expect(isUsableLiabilityAccount(ok)).toBe(true);
    expect(isUsableLiabilityAccount({ ...ok, active: false })).toBe(false);
    expect(
      isUsableLiabilityAccount({ ...ok, accountType: 'other-income' }),
    ).toBe(false);
    expect(isUsableLiabilityAccount(null)).toBe(false);
  });

  it('applies to the A/R account each invoice posted to, else the fallback', () => {
    const rows = [
      { referenceId: 1, accountId: 31 },
      { referenceId: 2, accountId: 32 },
      { referenceId: 1, accountId: 99 },
    ];
    expect(pickInvoiceArAccounts(rows, [1, 2, 3], 30)).toEqual({
      1: 31,
      2: 32,
      3: 30,
    });
  });

  it('serializes work under a MySQL named lock and always releases it', async () => {
    const calls: string[] = [];
    const trx: any = {
      raw: jest.fn(async (sql: string) => {
        calls.push(sql.split('(')[0]);
        return [[{ got: 1 }]];
      }),
    };
    await expect(
      withNamedLock(trx, 'k', async () => {
        calls.push('work');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(calls).toEqual(['SELECT GET_LOCK', 'work', 'SELECT RELEASE_LOCK']);

    const busy: any = { raw: jest.fn(async () => [[{ got: 0 }]]) };
    await expect(withNamedLock(busy, 'k', async () => 1)).rejects.toThrow();
  });

  it.each([[[[{ got: 0 }]]], [[[{ got: null }]]]])(
    'throws the retryable CUSTOMER_DEPOSIT_BUSY ServiceError (409) when GET_LOCK fails or times out',
    async (lockResult) => {
      const work = jest.fn(async () => 1);
      const busy: any = { raw: jest.fn(async () => lockResult) };
      const err: any = await withNamedLock(busy, 'k', work).catch((e) => e);
      expect(err).toBeInstanceOf(ServiceError);
      expect(err.errorType).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_BUSY);
      expect(err.httpStatus).toBe(HttpStatus.CONFLICT);
      expect(err.payload).toEqual({ lock: 'k', retryable: true });
      expect(work).not.toHaveBeenCalled();
      // Never release a lock that was not taken.
      expect(busy.raw).toHaveBeenCalledTimes(1);
    },
  );
});

describe('B1 lock-conflict retry', () => {
  const deadlock = () =>
    Object.assign(new Error('Deadlock found'), { code: 'ER_LOCK_DEADLOCK' });
  const noSleep = async () => undefined;

  it('recognises MySQL deadlocks and lock wait timeouts, raw or wrapped by Objection', () => {
    expect(isLockConflictError(deadlock())).toBe(true);
    expect(isLockConflictError({ errno: 1205 })).toBe(true);
    expect(
      isLockConflictError({ nativeError: { code: 'ER_LOCK_WAIT_TIMEOUT' } }),
    ).toBe(true);
    expect(isLockConflictError({ code: 'ER_DUP_ENTRY' })).toBe(false);
    expect(isLockConflictError(undefined)).toBe(false);
  });

  it('retries a deadlocked unit of work and returns its result', async () => {
    const work = jest
      .fn()
      .mockRejectedValueOnce(deadlock())
      .mockResolvedValueOnce('ok');
    await expect(withLockConflictRetry(work, 3, noSleep)).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('gives up after 3 attempts with the retryable CUSTOMER_DEPOSIT_BUSY (409), never the raw error', async () => {
    const work = jest.fn().mockRejectedValue(deadlock());
    const err: any = await withLockConflictRetry(work, 3, noSleep).catch(
      (e) => e,
    );
    expect(work).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.errorType).toBe(CustomerDepositError.CUSTOMER_DEPOSIT_BUSY);
    expect(err.httpStatus).toBe(HttpStatus.CONFLICT);
    expect(err.payload).toEqual({ retryable: true });
  });

  it('does not retry other errors', async () => {
    const boom = new Error('boom');
    const work = jest.fn().mockRejectedValue(boom);
    await expect(withLockConflictRetry(work, 3, noSleep)).rejects.toBe(boom);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
