import { PaymentReceivedValidators } from '@/modules/PaymentReceived/commands/PaymentReceivedValidators.service';

/**
 * Evenbooks A5 review fix: on edit, an invoice's allowed payment must add back only the old
 * payment lines for THAT invoice, not every old line of the payment.
 */
const invoicesProxy = (invoices: Array<{ id: number; dueAmount: number }>) =>
  (() => ({
    query: () => {
      const q: any = {
        whereIn: () => q,
        forUpdate: () => q,
        then: (res: any, rej: any) => Promise.resolve(invoices).then(res, rej),
      };
      return q;
    },
  })) as any;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('A5 validateInvoicesPaymentsAmount (edit)', () => {
  // Payment P = 350: 300 applied to INV-1 (now fully paid), 50 unapplied. INV-2 has 20 due.
  const v = new PaymentReceivedValidators(
    null as any,
    null as any,
    invoicesProxy([
      { id: 1, dueAmount: 0 },
      { id: 2, dueAmount: 20 },
    ]),
    null as any,
  );
  const oldEntries = [{ invoiceId: 1, paymentAmount: 300 }] as any;

  it('rejects applying 50 of the credit to an invoice with 20 due', async () => {
    expect(
      await codeOf(
        v.validateInvoicesPaymentsAmount(
          [
            { invoiceId: 1, paymentAmount: 300 },
            { invoiceId: 2, paymentAmount: 50 },
          ] as any,
          oldEntries,
        ),
      ),
    ).toBe('INVALID_PAYMENT_AMOUNT');
  });

  it('allows applying up to the invoice due amount', async () => {
    expect(
      await codeOf(
        v.validateInvoicesPaymentsAmount(
          [
            { invoiceId: 1, paymentAmount: 300 },
            { invoiceId: 2, paymentAmount: 20 },
          ] as any,
          oldEntries,
        ),
      ),
    ).toBeNull();
  });

  it('still adds back the invoice own old line (re-saving keeps 300 on INV-1)', async () => {
    expect(
      await codeOf(
        v.validateInvoicesPaymentsAmount(
          [{ invoiceId: 1, paymentAmount: 300 }] as any,
          oldEntries,
        ),
      ),
    ).toBeNull();
  });
});
