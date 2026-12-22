import { CommandCreditNoteDTOTransform } from '@/modules/CreditNotes/commands/CommandCreditNoteDTOTransform.service';
import { CreditNoteApplyToInvoices } from '@/modules/CreditNotesApplyInvoice/commands/CreditNoteApplyToInvoices.service';
import { VendorCreditDTOTransformService } from '@/modules/VendorCredit/commands/VendorCreditDTOTransform.service';

describe('Used amount of a credit', () => {
  it.each([
    [CommandCreditNoteDTOTransform, 'invoicesAmount'],
    [VendorCreditDTOTransformService, 'invoicedAmount'],
  ])('is compared without float noise (%p)', (Service: any, appliedField) => {
    const validate = (total: number) =>
      new Service().validateCreditAmountNotBelowUsed(
        { refundedAmount: 0.1, [appliedField]: 0.2, currencyCode: 'USD' },
        total,
      );

    expect(() => validate(0.3)).not.toThrow();
    expect(() => validate(0.29)).toThrow();
  });
});

describe('CreditNoteApplyToInvoices.validateInvoicesRemainingAmount', () => {
  const validate = (...amounts: number[]) =>
    new (CreditNoteApplyToInvoices as any)().validateInvoicesRemainingAmount(
      [{ id: 1, dueAmount: 100, currencyCode: 'USD' }],
      amounts.map((amount) => ({ invoiceId: 1, amount })),
    );

  it('sums the parts of one invoice', () => {
    expect(() => validate(60, 40)).not.toThrow();
    expect(() => validate(80, 80)).toThrow();
    expect(() => validate(60, 40.01)).toThrow();
  });
});
