import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { CreditNoteApplyToInvoices } from '@/modules/CreditNotesApplyInvoice/commands/CreditNoteApplyToInvoices.service';
import { ApplyVendorCreditToBillsService } from '@/modules/VendorCreditsApplyBills/command/ApplyVendorCreditToBills.service';
import { CreatePaymentReceivedService } from '@/modules/PaymentReceived/commands/CreatePaymentReceived.serivce';
import { CreateBillPaymentService } from '@/modules/BillPayments/commands/CreateBillPayment.service';
import { CustomerCreditsService } from '@/modules/ob/BankDeposits/CustomerCredits.service';
import { unappliedMilli } from '@/modules/ob/BankDeposits/BankDeposits.utils';
import { refundDocumentTotals } from '@/modules/ob/BankDeposits/RefundedPayments';
import {
  ascendingIds,
  assertWithinDue,
  assertWithinRemaining,
  BILL_EXCEEDS_DUE,
  CreditGroup,
  INVOICE_EXCEEDS_DUE,
  invalid,
  sumPerTarget,
  toMilli,
  validateGroups,
} from './CreditApplications.rules';
import {
  PayBillsWithCreditsDto,
  ReceivePaymentWithCreditsDto,
} from './dtos/CreditApplications.dto';

/**
 * Evenbooks P4b (D5): credits applied together with the payment, all in one transaction.
 *
 * 1. The body is checked before any lock (duplicates, amounts above zero).
 * 2. Rows are locked in a fixed order, invoices (bills) by ascending id, then credits by
 *    ascending id, so two concurrent requests queue instead of deadlocking.
 * 3. Entries are summed per invoice (bill) across every credit and the payment and checked
 *    against the locked due amount; each credit's entries against its locked remaining credit.
 * 4. The engine's own apply and payment services then run inside the same transaction (their
 *    row locks are already held; their balance-sync subscribers throw instead of swallowing).
 * Nothing here posts to the ledger: applying credit moves no money; payments post as before.
 */
@Injectable()
export class CreditApplicationsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly applyCreditNote: CreditNoteApplyToInvoices,
    private readonly applyVendorCredit: ApplyVendorCreditToBillsService,
    private readonly createPaymentReceived: CreatePaymentReceivedService,
    private readonly createBillPayment: CreateBillPaymentService,
    private readonly customerCredits: CustomerCreditsService,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,
    @Inject(VendorCredit.name)
    private readonly vendorCreditModel: TenantModelProxy<typeof VendorCredit>,
    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,
  ) {}

  public async receivePayment(
    dto: ReceivePaymentWithCreditsDto,
    outerTrx?: Knex.Transaction,
  ) {
    const customerId = Number(dto.customerId);
    const creditGroups: CreditGroup[] = (dto.creditMemos || []).map((c) => ({
      sourceId: Number(c.creditNoteId),
      entries: c.entries.map((e) => ({
        targetId: Number(e.invoiceId),
        amount: e.amount,
      })),
    }));
    const unappliedGroups: CreditGroup[] = (dto.unappliedPayments || []).map(
      (c) => ({
        sourceId: Number(c.paymentReceivedId),
        entries: c.entries.map((e) => ({
          targetId: Number(e.invoiceId),
          amount: e.amount,
        })),
      }),
    );
    const payment = dto.payment || null;
    const paymentGroup: CreditGroup[] = payment
      ? [
          {
            sourceId: 0,
            entries: (payment.entries || []).map((e) => ({
              targetId: Number(e.invoiceId),
              amount: e.paymentAmount,
            })),
          },
        ]
      : [];
    // 1. The body, before any lock.
    validateGroups('credit memo', creditGroups);
    validateGroups('unapplied payment', unappliedGroups);
    if (payment && Number(payment.customerId) !== customerId) {
      throw invalid('The payment is for a different customer.');
    }
    if (payment) {
      // A payment's lines may be empty (all unapplied), but no invoice twice and no negatives.
      const ids = paymentGroup[0].entries.map((e) => e.targetId);
      if (new Set(ids).size !== ids.length) {
        throw invalid('The payment lists the same invoice twice.');
      }
      if (paymentGroup[0].entries.some((e) => toMilli(e.amount) < 0)) {
        throw invalid('Every amount must be above zero.');
      }
    }
    if (!creditGroups.length && !unappliedGroups.length && !payment) {
      throw invalid('Nothing to apply: add a payment or a credit.');
    }
    const all = [...creditGroups, ...unappliedGroups, ...paymentGroup];

    return this.uow.withTransaction(async (trx) => {
      // 2. Locks: invoices, then credit memos, then unapplied payments, each by ascending id.
      const invoiceIds = ascendingIds(
        all.flatMap((g) => g.entries.map((e) => e.targetId)),
      );
      const invoices = invoiceIds.length
        ? await this.invoiceModel()
            .query(trx)
            .whereIn('id', invoiceIds)
            .orderBy('id')
            .forUpdate()
        : [];
      for (const id of invoiceIds) {
        const inv = invoices.find((i) => i.id === id);
        if (!inv || Number(inv.customerId) !== customerId) {
          throw invalid('An invoice was not found for this customer.', {
            invoice_id: id,
          });
        }
      }
      const creditNotes = creditGroups.length
        ? await this.creditNoteModel()
            .query(trx)
            .whereIn('id', ascendingIds(creditGroups.map((g) => g.sourceId)))
            .orderBy('id')
            .forUpdate()
        : [];
      const payments = unappliedGroups.length
        ? await this.paymentModel()
            .query(trx)
            .whereIn('id', ascendingIds(unappliedGroups.map((g) => g.sourceId)))
            .orderBy('id')
            .forUpdate()
            .withGraphFetched('entries')
        : [];
      const refunded = await refundDocumentTotals(
        trx,
        payments.map((p) => p.id),
      );

      // 3. Sums against the locked rows.
      assertWithinDue(
        sumPerTarget(all),
        new Map(invoices.map((i) => [i.id, toMilli(i.dueAmount)])),
        INVOICE_EXCEEDS_DUE,
      );
      for (const group of creditGroups) {
        const note = creditNotes.find((c) => c.id === group.sourceId);
        if (!note || Number(note.customerId) !== customerId || !note.openedAt) {
          throw invalid('A credit memo was not found for this customer.', {
            credit_note_id: group.sourceId,
          });
        }
        assertWithinRemaining(group, toMilli(note.creditsRemaining));
      }
      for (const group of unappliedGroups) {
        const p = payments.find((x) => x.id === group.sourceId);
        if (!p || Number(p.customerId) !== customerId) {
          throw invalid('A payment was not found for this customer.', {
            payment_received_id: group.sourceId,
          });
        }
        const remaining = unappliedMilli(p) - (refunded.get(p.id)?.credit ?? 0);
        assertWithinRemaining(group, remaining);
      }

      // 4. Apply credits, then create the payment.
      for (const group of [...creditGroups].sort(
        (a, b) => a.sourceId - b.sourceId,
      )) {
        await this.applyCreditNote.applyCreditNoteToInvoices(
          group.sourceId,
          {
            entries: group.entries.map((e) => ({
              invoiceId: e.targetId,
              amount: e.amount,
            })),
          } as any,
          trx,
        );
      }
      const appliedPayments = [];
      for (const group of [...unappliedGroups].sort(
        (a, b) => a.sourceId - b.sourceId,
      )) {
        appliedPayments.push(
          await this.customerCredits.applyCredit(
            {
              paymentReceivedId: group.sourceId,
              entries: group.entries.map((e) => ({
                invoiceId: e.targetId,
                amount: e.amount,
              })),
            },
            trx,
          ),
        );
      }
      const created = payment
        ? await this.createPaymentReceived.createPaymentReceived(
            { ...payment, customerId },
            trx,
          )
        : null;
      return {
        customerId,
        paymentReceivedId: created?.id ?? null,
        creditNoteIds: creditGroups.map((g) => g.sourceId),
        appliedPayments: appliedPayments.map((a) => a.paymentReceivedId),
      };
    }, outerTrx);
  }

  public async payBills(
    dto: PayBillsWithCreditsDto,
    outerTrx?: Knex.Transaction,
  ) {
    const paymentsDto = dto.payments || [];
    const creditGroups: CreditGroup[] = (dto.vendorCredits || []).map((c) => ({
      sourceId: Number(c.vendorCreditId),
      entries: c.entries.map((e) => ({
        targetId: Number(e.billId),
        amount: e.amount,
      })),
    }));
    // 1. The body, before any lock.
    validateGroups('vendor credit', creditGroups);
    const paymentGroups: CreditGroup[] = paymentsDto.map((p) => ({
      sourceId: Number(p.vendorId),
      entries: (p.entries || []).map((e) => ({
        targetId: Number(e.billId),
        amount: e.paymentAmount,
      })),
    }));
    // One payment per vendor; each payment's lines are positive and name a bill once.
    validateGroups('vendor payment', paymentGroups);
    if (!creditGroups.length && !paymentGroups.length) {
      throw invalid('Nothing to apply: add a payment or a credit.');
    }
    const all = [...creditGroups, ...paymentGroups];

    return this.uow.withTransaction(async (trx) => {
      // 2. Locks: bills, then vendor credits, each by ascending id.
      const billIds = ascendingIds(
        all.flatMap((g) => g.entries.map((e) => e.targetId)),
      );
      const bills = await this.billModel()
        .query(trx)
        .whereIn('id', billIds)
        .orderBy('id')
        .forUpdate();
      const credits = creditGroups.length
        ? await this.vendorCreditModel()
            .query(trx)
            .whereIn('id', ascendingIds(creditGroups.map((g) => g.sourceId)))
            .orderBy('id')
            .forUpdate()
        : [];
      const billVendor = new Map(bills.map((b) => [b.id, Number(b.vendorId)]));
      const assertBillsOf = (group: CreditGroup, vendorId: number) => {
        for (const e of group.entries) {
          if (billVendor.get(e.targetId) !== vendorId) {
            throw invalid('A bill was not found for this vendor.', {
              bill_id: e.targetId,
            });
          }
        }
      };

      // 3. Sums against the locked rows.
      for (const group of paymentGroups) assertBillsOf(group, group.sourceId);
      for (const group of creditGroups) {
        const credit = credits.find((c) => c.id === group.sourceId);
        if (!credit || !credit.openedAt) {
          throw invalid('A vendor credit was not found.', {
            vendor_credit_id: group.sourceId,
          });
        }
        assertBillsOf(group, Number(credit.vendorId));
      }
      assertWithinDue(
        sumPerTarget(all),
        new Map(bills.map((b) => [b.id, toMilli(b.dueAmount)])),
        BILL_EXCEEDS_DUE,
      );
      for (const group of creditGroups) {
        const credit = credits.find((c) => c.id === group.sourceId)!;
        assertWithinRemaining(group, toMilli(credit.creditsRemaining));
      }

      // 4. Apply vendor credits, then one bill payment per vendor.
      for (const group of [...creditGroups].sort(
        (a, b) => a.sourceId - b.sourceId,
      )) {
        await this.applyVendorCredit.applyVendorCreditToBills(
          group.sourceId,
          {
            entries: group.entries.map((e) => ({
              billId: e.targetId,
              amount: e.amount,
            })),
          },
          trx,
        );
      }
      const billPaymentIds: number[] = [];
      for (const payment of paymentsDto) {
        const created = await this.createBillPayment.createBillPayment(
          payment,
          trx,
        );
        billPaymentIds.push(created.id);
      }
      return {
        billPaymentIds,
        vendorCreditIds: creditGroups.map((g) => g.sourceId),
      };
    }, outerTrx);
  }
}
