import {
  cashflowTransactionsToVoid,
  matchCreatedPayments,
} from './undoReversal.utils';
import { voidLedgerGuardCodes } from '../Void/VoidDocument.service';

describe('C1u undo as reversal helpers', () => {
  describe('cashflowTransactionsToVoid', () => {
    it('returns each cashflow transaction once, ignoring other reference types', () => {
      expect(
        cashflowTransactionsToVoid([
          { categorizeRefType: 'CashflowTransaction', categorizeRefId: 4 },
          { categorizeRefType: 'CashflowTransaction', categorizeRefId: 4 },
          { categorizeRefType: 'BankFeedPosting', categorizeRefId: 9 },
          { categorizeRefType: 'Expense', categorizeRefId: 2 },
          { categorizeRefType: null, categorizeRefId: null },
        ]),
      ).toEqual([4]);
    });

    it('handles no lines', () => {
      expect(cashflowTransactionsToVoid(undefined)).toEqual([]);
    });
  });

  describe('matchCreatedPayments', () => {
    it('finds the payment the engine created for a matched invoice', () => {
      expect(
        matchCreatedPayments(
          [
            { referenceType: 'SaleInvoice', referenceId: 10 },
            { referenceType: 'PaymentReceive', referenceId: 55 },
          ],
          [{ paymentType: 'PaymentReceive', paymentId: 55, documentId: 10 }],
        ),
      ).toEqual([{ referenceType: 'PaymentReceive', referenceId: 55 }]);
    });

    it('finds the bill payment the engine created for a matched bill', () => {
      expect(
        matchCreatedPayments(
          [
            { referenceType: 'Bill', referenceId: 3 },
            { referenceType: 'BillPayment', referenceId: 8 },
          ],
          [{ paymentType: 'BillPayment', paymentId: 8, documentId: 3 }],
        ),
      ).toEqual([{ referenceType: 'BillPayment', referenceId: 8 }]);
    });

    it('leaves a payment the user matched directly alone', () => {
      expect(
        matchCreatedPayments(
          [{ referenceType: 'PaymentReceive', referenceId: 55 }],
          [{ paymentType: 'PaymentReceive', paymentId: 55, documentId: 10 }],
        ),
      ).toEqual([]);
    });

    it('does not treat a directly matched payment of another invoice as created', () => {
      expect(
        matchCreatedPayments(
          [
            { referenceType: 'SaleInvoice', referenceId: 10 },
            { referenceType: 'PaymentReceive', referenceId: 55 },
            { referenceType: 'PaymentReceive', referenceId: 60 },
          ],
          [
            { paymentType: 'PaymentReceive', paymentId: 55, documentId: 10 },
            { paymentType: 'PaymentReceive', paymentId: 60, documentId: 11 },
          ],
        ),
      ).toEqual([{ referenceType: 'PaymentReceive', referenceId: 55 }]);
    });

    it('ignores expenses, journals and other direct matches', () => {
      expect(
        matchCreatedPayments(
          [
            { referenceType: 'Expense', referenceId: 1 },
            { referenceType: 'ManualJournal', referenceId: 2 },
          ],
          [],
        ),
      ).toEqual([]);
    });
  });

  describe('voidLedgerGuardCodes', () => {
    it('the A1 void refuses bank-feed documents', () => {
      const codes = voidLedgerGuardCodes();
      expect(codes.categorized?.code).toBe('DOCUMENT_FROM_BANK_FEED');
      expect(codes.reconciled.code).toBe('DOCUMENT_RECONCILED');
    });

    it('the bank-feed undo skips the origin check and keeps the engine reconciliation code', () => {
      const codes = voidLedgerGuardCodes({ fromBankFeedUndo: true });
      expect(codes.categorized).toBeUndefined();
      expect(codes.reconciled.code).toBe(
        'BANK_RECONCILIATION_TRANSACTION_LOCKED',
      );
    });

    it('the bank-feed undo keeps the engine code for a transaction matched by another line', () => {
      expect(
        voidLedgerGuardCodes({ fromBankFeedUndo: true }).matched.code,
      ).toBe('CANNOT_DELETE_TRANSACTION_MATCHED');
      expect(voidLedgerGuardCodes().matched.code).toBe(
        'DOCUMENT_MATCHED_TO_BANK',
      );
    });
  });
});
