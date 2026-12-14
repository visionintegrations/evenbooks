import { ClassConstructor } from 'class-transformer';
import { events } from '@/common/events/events';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CreateSaleInvoiceDto } from '@/modules/SaleInvoices/dtos/SaleInvoice.dto';
import { CreateSaleReceiptDto } from '@/modules/SaleReceipts/dtos/SaleReceipt.dto';
import { CreateSaleEstimateDto } from '@/modules/SaleEstimates/dtos/SaleEstimate.dto';
import { CreateCreditNoteDto } from '@/modules/CreditNotes/dtos/CreditNote.dto';
import { CreateBillDto } from '@/modules/Bills/dtos/Bill.dto';
import { CreateExpenseDto } from '@/modules/Expenses/dtos/Expense.dto';
import { CreateVendorCreditDto } from '@/modules/VendorCredit/dtos/VendorCredit.dto';
import { CreateManualJournalDto } from '@/modules/ManualJournals/dtos/ManualJournal.dto';
import { CreateBankTransactionDto } from '@/modules/BankingTransactions/dtos/CreateBankTransaction.dto';
import { SaleInvoicesImportable } from '@/modules/SaleInvoices/commands/SaleInvoicesImportable';
import { SaleReceiptsImportable } from '@/modules/SaleReceipts/commands/SaleReceiptsImportable';
import { SaleEstimatesImportable } from '@/modules/SaleEstimates/SaleEstimatesImportable';
import { CreditNotesImportable } from '@/modules/CreditNotes/commands/CreditNotesImportable';
import { BillsImportable } from '@/modules/Bills/commands/BillsImportable';
import { ExpensesImportable } from '@/modules/Expenses/ExpensesImportable';
import { VendorCreditsImportable } from '@/modules/VendorCredit/commands/VendorCreditsImportable';
import { ManualJournalImportable } from '@/modules/ManualJournals/commands/ManualJournalsImport';
import { CreateBankTransactionService } from '@/modules/BankingTransactions/commands/CreateBankTransaction.service';
import type { RecurringTxnType } from './RecurringTransactions.types';

/**
 * Evenbooks B4: how each recurring type reaches the engine. The create services are the ones the engine's own
 * import uses (each calls the type's normal create command), resolved with ModuleRef `strict: false` like
 * `ImportableRegistry`, so no engine module needs to export anything new.
 */
export interface TxnEngineBinding {
  dto: ClassConstructor<object>;
  service: ClassConstructor<any>;
  create(service: any, dto: object, userId?: number): Promise<{ id: number }>;
  subject: AbilitySubject;
  createdEvent: string;
  /** The created record's id from the created event's payload. */
  idFromEvent(payload: any): number | undefined;
}

/** The importable's create, in its own transaction (no outer transaction is held, see the design note). */
const importable = (service: any, dto: object): Promise<{ id: number }> =>
  service.importable(dto);

export const TXN_ENGINE: Record<RecurringTxnType, TxnEngineBinding> = {
  invoice: {
    dto: CreateSaleInvoiceDto,
    service: SaleInvoicesImportable,
    create: importable,
    subject: AbilitySubject.SaleInvoice,
    createdEvent: events.saleInvoice.onCreated,
    idFromEvent: (p) => p?.saleInvoice?.id ?? p?.saleInvoiceId,
  },
  sales_receipt: {
    dto: CreateSaleReceiptDto,
    service: SaleReceiptsImportable,
    create: importable,
    subject: AbilitySubject.SaleReceipt,
    createdEvent: events.saleReceipt.onCreated,
    idFromEvent: (p) => p?.saleReceipt?.id ?? p?.saleReceiptId,
  },
  estimate: {
    dto: CreateSaleEstimateDto,
    service: SaleEstimatesImportable,
    create: importable,
    subject: AbilitySubject.SaleEstimate,
    createdEvent: events.saleEstimate.onCreated,
    idFromEvent: (p) => p?.saleEstimate?.id ?? p?.saleEstimateId,
  },
  credit_memo: {
    dto: CreateCreditNoteDto,
    service: CreditNotesImportable,
    create: importable,
    subject: AbilitySubject.CreditNote,
    createdEvent: events.creditNote.onCreated,
    idFromEvent: (p) => p?.creditNote?.id ?? p?.creditNoteId,
  },
  bill: {
    dto: CreateBillDto,
    service: BillsImportable,
    create: importable,
    subject: AbilitySubject.Bill,
    createdEvent: events.bill.onCreated,
    idFromEvent: (p) => p?.bill?.id ?? p?.billId,
  },
  expense: {
    dto: CreateExpenseDto,
    service: ExpensesImportable,
    create: importable,
    subject: AbilitySubject.Expense,
    createdEvent: events.expenses.onCreated,
    idFromEvent: (p) => p?.expense?.id ?? p?.expenseId,
  },
  vendor_credit: {
    dto: CreateVendorCreditDto,
    service: VendorCreditsImportable,
    create: importable,
    subject: AbilitySubject.VendorCredit,
    createdEvent: events.vendorCredit.onCreated,
    idFromEvent: (p) => p?.vendorCredit?.id ?? p?.vendorCreditId,
  },
  journal_entry: {
    dto: CreateManualJournalDto,
    service: ManualJournalImportable,
    create: importable,
    subject: AbilitySubject.ManualJournal,
    createdEvent: events.manualJournals.onCreated,
    idFromEvent: (p) => p?.manualJournal?.id ?? p?.manualJournalId,
  },
  transfer: {
    dto: CreateBankTransactionDto,
    service: CreateBankTransactionService,
    create: (service, dto, userId) =>
      service.newCashflowTransaction(dto, userId),
    subject: AbilitySubject.Cashflow,
    createdEvent: events.cashflow.onTransactionCreated,
    idFromEvent: (p) => p?.cashflowTransaction?.id,
  },
};
