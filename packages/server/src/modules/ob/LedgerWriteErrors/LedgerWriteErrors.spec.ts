import 'reflect-metadata';
import { BankingTransactionGLEntriesSubscriber } from '@/modules/BankingTransactions/subscribers/CashflowTransactionSubscriber';
import { BillPaymentGLEntriesSubscriber } from '@/modules/BillPayments/subscribers/BillPaymentGLEntriesSubscriber';
import { BillPaymentBillSyncSubscriber } from '@/modules/BillPayments/subscribers/BillPaymentBillSyncSubscriber';
import { BillGLEntriesSubscriber } from '@/modules/Bills/subscribers/BillGLEntriesSubscriber';
import * as creditNote from '@/modules/CreditNotes/subscribers/CreditNoteGLEntriesSubscriber';
import * as creditNoteRefund from '@/modules/CreditNotes/subscribers/RefundCreditNoteGLEntriesSubscriber';
import { RefundSyncCreditNoteBalanceSubscriber } from '@/modules/CreditNotes/subscribers/RefundSyncCreditNoteBalanceSubscriber';
import * as customer from '@/modules/Customers/subscribers/CustomerGLEntriesSubscriber';
import * as landedCost from '@/modules/EE/BillLandedCosts/commands/LandedCostGLEntries.subscriber';
import { LandedCostSyncCostTransactionsSubscriber } from '@/modules/EE/BillLandedCosts/commands/LandedCostSyncCostTransactions.subscriber';
import * as expense from '@/modules/Expenses/subscribers/ExpenseGLEntries.subscriber';
import * as adjustment from '@/modules/InventoryAdjutments/subscribers/InventoryAdjustmentGL.subscriber';
import * as costBeforeWrite from '@/modules/InventoryCost/subscribers/InventoryCostGLBeforeWriteSubscriber';
import * as journal from '@/modules/ManualJournals/commands/ManualJournalGLEntriesSubscriber';
import * as paymentCost from '@/modules/PaymentReceived/subscribers/PaymentReceivedCostGLEntriesSubscriber';
import * as payment from '@/modules/PaymentReceived/subscribers/PaymentReceivedGLEntriesSubscriber';
import { PaymentReceivedSyncInvoicesSubscriber } from '@/modules/PaymentReceived/subscribers/PaymentReceivedSyncInvoices';
import * as invoiceCost from '@/modules/SaleInvoices/subscribers/InvoiceCostGLEntriesSubscriber';
import * as invoice from '@/modules/SaleInvoices/subscribers/InvoiceGLEntriesSubscriber';
import * as invoicePayments from '@/modules/SaleInvoices/subscribers/InvoicePaymentGLRewriteSubscriber';
import * as receiptCost from '@/modules/SaleReceipts/subscribers/SaleReceiptCostGLEntriesSubscriber';
import * as receipt from '@/modules/SaleReceipts/subscribers/SaleReceiptGLEntriesSubscriber';
import { WriteBillTaxTransactionsSubscriber } from '@/modules/TaxRates/subscribers/WriteBillTaxTransactionsSubscriber';
import { WriteInvoiceTaxTransactionsSubscriber } from '@/modules/TaxRates/subscribers/WriteInvoiceTaxTransactionsSubscriber';
import * as vendorCredit from '@/modules/VendorCredit/subscribers/VendorCreditGLEntriesSubscriber';
import * as vendorCreditRefund from '@/modules/VendorCreditsRefund/subscribers/RefundVendorCreditGLEntriesSubscriber';
import { RefundSyncVendorCreditBalanceSubscriber } from '@/modules/VendorCreditsRefund/subscribers/RefundSyncVendorCreditBalanceSubscriber';
import * as vendor from '@/modules/Vendors/subscribers/VendorGLEntriesSubscriber';
import { InventoryAdjustmentCostGLEntries } from '@/modules/ob/InventoryAdjustments/InventoryAdjustmentCostGLEntries.service';

// Handlers that only move the next document number; they write no ledger rows.
const NUMBERING = [
  'handleJournalNumberIncrement',
  'incrementTransactionNumberOnceTransactionCreated',
];

type Subscriber = { name: string; prototype: any };

const subscribers: Subscriber[] = [
  BankingTransactionGLEntriesSubscriber,
  BillPaymentGLEntriesSubscriber,
  BillGLEntriesSubscriber,
  InventoryAdjustmentCostGLEntries,
  // Balance and tax syncs of the same events.
  BillPaymentBillSyncSubscriber,
  PaymentReceivedSyncInvoicesSubscriber,
  RefundSyncCreditNoteBalanceSubscriber,
  RefundSyncVendorCreditBalanceSubscriber,
  LandedCostSyncCostTransactionsSubscriber,
  WriteBillTaxTransactionsSubscriber,
  WriteInvoiceTaxTransactionsSubscriber,
  ...[
    creditNote,
    creditNoteRefund,
    customer,
    landedCost,
    expense,
    adjustment,
    costBeforeWrite,
    journal,
    paymentCost,
    payment,
    invoiceCost,
    invoice,
    invoicePayments,
    receiptCost,
    receipt,
    vendorCredit,
    vendorCreditRefund,
    vendor,
  ].flatMap((module) => Object.values(module) as Subscriber[]),
];

/**
 * `@OnEvent` logs and swallows a handler's error unless `suppressErrors` is
 * false, which would commit a document without its ledger entries.
 */
describe('ledger writers and balance syncs let their errors roll the document back', () => {
  it.each(subscribers.map((subscriber) => [subscriber.name, subscriber]))(
    '%s',
    (_name, subscriber) => {
      const proto = subscriber.prototype;
      const listeners = Object.getOwnPropertyNames(proto)
        .filter((method) => !NUMBERING.includes(method))
        .flatMap((method) =>
          (
            Reflect.getMetadata('EVENT_LISTENER_METADATA', proto[method]) ?? []
          ).map((listener: any) => ({ method, ...listener })),
        );

      expect(listeners.length).toBeGreaterThan(0);
      for (const { method, event, options } of listeners) {
        expect({ method, event, ...options }).toEqual({
          method,
          event,
          suppressErrors: false,
        });
      }
    },
  );
});
