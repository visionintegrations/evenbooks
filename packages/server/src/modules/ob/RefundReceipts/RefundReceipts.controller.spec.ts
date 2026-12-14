import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CreditNoteAction } from '@/modules/CreditNotes/types/CreditNotes.types';
import { ObRefundReceiptsController } from './RefundReceipts.controller';

const required = (handler: keyof ObRefundReceiptsController) =>
  Reflect.getMetadata(
    REQUIRED_PERMISSION_KEY,
    ObRefundReceiptsController.prototype[handler],
  );

describe('ObRefundReceiptsController permissions (P4b review)', () => {
  it('create needs credit memo Create AND Refund', () => {
    expect(required('create')).toEqual([
      { ability: CreditNoteAction.Create, subject: AbilitySubject.CreditNote },
      { ability: CreditNoteAction.Refund, subject: AbilitySubject.CreditNote },
    ]);
  });

  it('void needs credit memo Delete AND Refund', () => {
    expect(required('void')).toEqual([
      { ability: CreditNoteAction.Delete, subject: AbilitySubject.CreditNote },
      { ability: CreditNoteAction.Refund, subject: AbilitySubject.CreditNote },
    ]);
  });

  it('text edits need credit memo Edit only', () => {
    expect(required('edit')).toEqual([
      { ability: CreditNoteAction.Edit, subject: AbilitySubject.CreditNote },
    ]);
  });
});
