import { PaymentReceivedValidators } from '@/modules/PaymentReceived/commands/PaymentReceivedValidators.service';
import { BillPaymentValidators } from '@/modules/BillPayments/commands/BillPaymentValidators.service';
import { CreditNoteApplyToInvoices } from '@/modules/CreditNotesApplyInvoice/commands/CreditNoteApplyToInvoices.service';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { exceedsDocumentAmount } from './document-amount';

/** 37.20 left on the document, as floating point subtracts it. */
const document = { id: 1, dueAmount: 3317.2 - 3280, currencyCode: 'USD' };

const model = (row: object) =>
  (() => ({ query: () => ({ whereIn: async () => [row] }) })) as any;

const none = undefined as any;

const checks: Record<string, (amount: number) => Promise<unknown>> = {
  'invoice payment': (paymentAmount) =>
    new PaymentReceivedValidators(
      none,
      none,
      model(document),
      none,
    ).validateInvoicesPaymentsAmount([{ invoiceId: 1, paymentAmount }] as any),
  'bill payment': (paymentAmount) =>
    new BillPaymentValidators(
      model(document),
      none,
      none,
      none,
    ).validateBillsDueAmount([{ billId: 1, paymentAmount }] as any),
  'credit note': async (amount) =>
    (
      new CreditNoteApplyToInvoices(none, none, none, none, none, none) as any
    ).validateInvoicesRemainingAmount([document], [{ invoiceId: 1, amount }]),
  'vendor credit': async (amount) =>
    (
      new ApplyVendorCreditToBillsService(
        none,
        none,
        none,
        none,
        none,
        none,
      ) as any
    ).validateBillsRemainingAmount([document], amount),
};

describe('exceedsDocumentAmount', () => {
  it('starts from an amount due below its exact value', () => {
    expect(document.dueAmount).toBeLessThan(37.2);
  });

  describe.each(Object.keys(checks))('%s', (name) => {
    it('takes the exact final amount', async () => {
      await expect(checks[name](37.2)).resolves.toBeUndefined();
    });

    it('refuses one cent more', async () => {
      await expect(checks[name](37.21)).rejects.toThrow();
    });
  });

  it("uses the document currency's scale", () => {
    expect(exceedsDocumentAmount(37.201, 37.2, 'KWD')).toBe(true);
    expect(exceedsDocumentAmount(1.1 + 2.2, 3.3, 'KWD')).toBe(false);
    expect(exceedsDocumentAmount(101, 100, 'JPY')).toBe(true);
  });
});
