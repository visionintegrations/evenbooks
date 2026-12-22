import { HttpStatus } from '@nestjs/common';
import { assertLedgerRowsUnlocked, LedgerGuardCodes } from './ledgerGuards';

/** A knex-like fake supporting where / whereIn / first over in-memory rows. */
const fakeTrx =
  (rows: Record<string, any[]>, locked: string[] = []): any =>
  (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const b: any = {
      where: (col: string, v: unknown) => {
        filters.push((r) => r[col] === v);
        return b;
      },
      whereIn: (col: string, vs: unknown[]) => {
        filters.push((r) => vs.includes(r[col]));
        return b;
      },
      forUpdate: () => {
        locked.push(table);
        return b;
      },
      first: async () =>
        (rows[table] || []).find((r) => filters.every((f) => f(r))),
    };
    return b;
  };

const FEE_CODES: LedgerGuardCodes = {
  reconciled: { code: 'PAYMENT_FEE_RECONCILED', message: 'r' },
  matched: { code: 'PAYMENT_FEE_MATCHED', message: 'm' },
  status: HttpStatus.CONFLICT,
};
const A1_CODES: LedgerGuardCodes = {
  reconciled: { code: 'DOCUMENT_RECONCILED', message: 'r' },
  matched: { code: 'DOCUMENT_MATCHED_TO_BANK', message: 'm' },
  categorized: { code: 'DOCUMENT_FROM_BANK_FEED', message: 'c' },
};
const ref = { glTypes: ['ObPaymentFee'], referenceId: 5, glIds: [11, 12] };

describe('assertLedgerRowsUnlocked (M7e)', () => {
  it('passes when nothing is reconciled, matched or categorized', async () => {
    await expect(
      assertLedgerRowsUnlocked(fakeTrx({}), ref, FEE_CODES),
    ).resolves.toBeUndefined();
  });

  it('refuses a reconciled ledger row with the caller code, status and reconciliation id', async () => {
    const trx = fakeTrx({
      bankReconciliationTransactions: [
        { accountTransactionId: 12, reconciliationId: 3 },
      ],
    });
    await expect(
      assertLedgerRowsUnlocked(trx, ref, FEE_CODES),
    ).rejects.toMatchObject({
      errorType: 'PAYMENT_FEE_RECONCILED',
      httpStatus: HttpStatus.CONFLICT,
      payload: { reconciliationId: 3 },
    });
  });

  it('reads the reconciliation links with a lock', async () => {
    const locked: string[] = [];
    await assertLedgerRowsUnlocked(fakeTrx({}, locked), ref, FEE_CODES);
    expect(locked).toEqual(['bankReconciliationTransactions']);
  });

  it('ignores reconciliation rows of other ledger rows', async () => {
    const trx = fakeTrx({
      bankReconciliationTransactions: [
        { accountTransactionId: 99, reconciliationId: 3 },
      ],
    });
    await expect(
      assertLedgerRowsUnlocked(trx, ref, FEE_CODES),
    ).resolves.toBeUndefined();
  });

  it('refuses a document matched to a bank transaction', async () => {
    const trx = fakeTrx({
      matchedBankTransactions: [
        { id: 1, referenceType: 'ObPaymentFee', referenceId: 5 },
      ],
    });
    await expect(
      assertLedgerRowsUnlocked(trx, ref, FEE_CODES),
    ).rejects.toMatchObject({ errorType: 'PAYMENT_FEE_MATCHED' });
  });

  it('keeps the A1 codes and the engine default status for a document void', async () => {
    const trx = fakeTrx({
      matchedBankTransactions: [
        { id: 1, referenceType: 'SaleInvoice', referenceId: 5 },
      ],
    });
    await expect(
      assertLedgerRowsUnlocked(
        trx,
        { ...ref, glTypes: ['SaleInvoice'] },
        A1_CODES,
      ),
    ).rejects.toMatchObject({
      errorType: 'DOCUMENT_MATCHED_TO_BANK',
      httpStatus: HttpStatus.BAD_REQUEST,
    });
  });

  it('refuses a document created from a bank-feed line only when the caller asks', async () => {
    const rows = {
      uncategorizedCashflowTransactions: [
        { id: 1, categorizeRefType: 'ObPaymentFee', categorizeRefId: 5 },
      ],
    };
    await expect(
      assertLedgerRowsUnlocked(fakeTrx(rows), ref, FEE_CODES),
    ).resolves.toBeUndefined();
    await expect(
      assertLedgerRowsUnlocked(fakeTrx(rows), ref, A1_CODES),
    ).rejects.toMatchObject({ errorType: 'DOCUMENT_FROM_BANK_FEED' });
  });
});
