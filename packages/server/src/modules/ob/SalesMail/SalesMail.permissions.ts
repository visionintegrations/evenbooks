import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { SaleInvoiceAction } from '@/modules/SaleInvoices/SaleInvoice.types';
import { SaleEstimateAction } from '@/modules/SaleEstimates/types/SaleEstimates.types';
import { SaleReceiptAction } from '@/modules/SaleReceipts/types/SaleReceipts.types';
import { PaymentReceiveAction } from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { CreditNoteAction } from '@/modules/CreditNotes/types/CreditNotes.types';
import { SENT_DOC_TYPES, SentDocType } from './SalesMail.rules';

const VIEW: Record<SentDocType, { ability: string; subject: AbilitySubject }> =
  {
    invoice: {
      ability: SaleInvoiceAction.View,
      subject: AbilitySubject.SaleInvoice,
    },
    estimate: {
      ability: SaleEstimateAction.View,
      subject: AbilitySubject.SaleEstimate,
    },
    receipt: {
      ability: SaleReceiptAction.View,
      subject: AbilitySubject.SaleReceipt,
    },
    payment: {
      ability: PaymentReceiveAction.View,
      subject: AbilitySubject.PaymentReceive,
    },
    credit_note: {
      ability: CreditNoteAction.View,
      subject: AbilitySubject.CreditNote,
    },
    statement: {
      ability: CustomerAction.View,
      subject: AbilitySubject.Customer,
    },
  };

/** The view ability that guards a document type's sent-mail log (same right as reading the document). */
export const sentMailViewPermission = (docType: SentDocType) => VIEW[docType];

/** 400 for an unknown type, 403 without the matching view ability; returns the checked type. */
export function assertCanViewSentMails(
  docType: unknown,
  ability: { can(action: string, subject: string): boolean } | undefined,
): SentDocType {
  if (!(SENT_DOC_TYPES as readonly unknown[]).includes(docType))
    throw new BadRequestException(`Unknown document type: ${String(docType)}`);
  const { ability: action, subject } = VIEW[docType as SentDocType];
  if (!ability?.can(action, subject))
    throw new ForbiddenException(
      `You are not allowed to view ${subject} records.`,
    );
  return docType as SentDocType;
}
