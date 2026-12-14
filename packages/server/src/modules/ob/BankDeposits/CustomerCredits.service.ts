import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { PaymentReceivesApplication } from '@/modules/PaymentReceived/PaymentReceived.application';
import {
  BankDepositError,
  depositError,
  fromMilli,
  mergeCreditEntries,
  unappliedMilli,
} from './BankDeposits.utils';
import { ApplyCustomerCreditDto } from './dtos/BankDeposit.dto';
import { refundDocumentTotals } from './RefundedPayments';

/**
 * Evenbooks A5: unapplied customer payments (credit held on A/R) and applying them to
 * invoices. Applying adds invoice lines to the original payment through the engine's edit
 * path, so the engine's invoice checks and GL rewrite apply unchanged.
 */
@Injectable()
export class CustomerCreditsService {
  constructor(
    private readonly paymentsApp: PaymentReceivesApplication,
    private readonly uow: UnitOfWork,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,
  ) {}

  public async getCredits(customerId: number) {
    const payments = await this.paymentModel()
      .query()
      .where('customer_id', customerId)
      .withGraphFetched('entries')
      .orderBy([
        { column: 'payment_date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
    // M7d: credit already refunded online is no longer the customer's to apply.
    const refunded = payments.length
      ? await refundDocumentTotals(
          this.paymentModel().knex(),
          payments.map((p) => p.id),
        )
      : new Map<number, { amount: number; credit: number }>();
    const credits = payments
      .map((p) => {
        const unapplied = unappliedMilli(p) - (refunded.get(p.id)?.credit ?? 0);
        return {
          paymentReceivedId: p.id,
          paymentReceiveNo: p.paymentReceiveNo,
          paymentDate: moment(p.paymentDate).format('YYYY-MM-DD'),
          currencyCode: p.currencyCode,
          amount: Number(p.amount),
          applied: fromMilli(Math.round(Number(p.amount) * 1000) - unapplied),
          unapplied: fromMilli(unapplied),
        };
      })
      .filter((c) => c.unapplied > 0);
    return {
      customerId,
      credits,
      total: fromMilli(
        credits.reduce((a, c) => a + Math.round(c.unapplied * 1000), 0),
      ),
    };
  }

  /**
   * Applies credit inside one transaction: the payment row is locked FOR UPDATE before its
   * lines are read, so concurrent applies serialise instead of overwriting each other.
   */
  public async applyCredit(
    dto: ApplyCustomerCreditDto,
    /** P4b: run inside the caller's transaction (receive payment with credits). */
    outerTrx?: Knex.Transaction,
  ) {
    return this.uow.withTransaction(async (trx) => {
      const payment = await this.paymentModel()
        .query(trx)
        .findById(dto.paymentReceivedId)
        .forUpdate()
        .withGraphFetched('[entries, attachments]');
      if (!payment) {
        throw depositError(BankDepositError.CUSTOMER_CREDIT_NOT_FOUND);
      }
      const invoiceIds = [...new Set(dto.entries.map((e) => e.invoiceId))];
      const invoices = await this.invoiceModel()
        .query(trx)
        .whereIn('id', invoiceIds)
        .where('customer_id', payment.customerId)
        .forUpdate();
      const invoiceDue = Object.fromEntries(
        invoices.map((inv) => [inv.id, inv.dueAmount]),
      );
      const entries = mergeCreditEntries(
        (payment.entries || []).map((e) => ({
          id: e.id,
          invoiceId: e.invoiceId,
          paymentAmount: e.paymentAmount,
          index: e.index,
        })),
        dto.entries.map((e) => ({ invoiceId: e.invoiceId, amount: e.amount })),
        payment.amount,
        invoiceDue,
      );
      await this.paymentsApp.editPaymentReceive(
        payment.id,
        {
          customerId: payment.customerId,
          paymentDate: moment(payment.paymentDate).format('YYYY-MM-DD'),
          amount: Number(payment.amount),
          exchangeRate: Number(payment.exchangeRate) || 1,
          referenceNo: payment.referenceNo || undefined,
          depositAccountId: payment.depositAccountId,
          paymentReceiveNo: payment.paymentReceiveNo,
          statement: payment.statement || undefined,
          branchId: payment.branchId || undefined,
          entries: entries as any,
          attachments: ((payment as any).attachments || []).map((a: any) => ({
            key: a.key,
          })),
        } as any,
        trx,
      );
      const after = await this.paymentModel()
        .query(trx)
        .findById(payment.id)
        .withGraphFetched('entries');
      return {
        paymentReceivedId: payment.id,
        applied: entries,
        remaining: fromMilli(unappliedMilli(after)),
      };
    }, outerTrx);
  }
}
