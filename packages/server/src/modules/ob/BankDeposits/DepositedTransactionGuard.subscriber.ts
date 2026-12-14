import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { SaleReceipt } from '@/modules/SaleReceipts/models/SaleReceipt';
import {
  IPaymentReceivedCreatingPayload,
  IPaymentReceivedDeletingPayload,
  IPaymentReceivedEditedPayload,
  IPaymentReceivedEditingPayload,
} from '@/modules/PaymentReceived/types/PaymentReceived.types';
import {
  ISaleReceiptDeletingPayload,
  ISaleReceiptEditedPayload,
} from '@/modules/SaleReceipts/types/SaleReceipts.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { ObBankDepositLine } from './models/ObBankDepositLine.model';
import { ObBankDeposit } from './models/ObBankDeposit.model';
import {
  BankDepositError,
  depositError,
  depositedItemUnchanged,
  sourceKey,
  validatePaymentReceivedAmounts,
} from './BankDeposits.utils';

/**
 * Evenbooks A5: keeps deposited payments/receipts consistent with their deposit, and
 * enforces the payment amount rules (unapplied payments, amount >= applied).
 */
@Injectable()
export class DepositedTransactionGuardSubscriber {
  constructor(
    @Inject(ObBankDepositLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBankDepositLine>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(SaleReceipt.name)
    private readonly receiptModel: TenantModelProxy<typeof SaleReceipt>,

    @Inject(ObBankDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObBankDeposit>,
  ) {}

  private async depositDate(depositId: number, trx?: Knex.Transaction) {
    const deposit = await this.depositModel().query(trx).findById(depositId);
    return deposit?.depositDate ?? null;
  }

  /** The live deposit line holding the given payment/receipt, if any. */
  public async findLiveLine(
    type: 'payment_received' | 'sale_receipt' | 'customer_deposit',
    id: number,
    trx?: Knex.Transaction,
  ) {
    try {
      return await this.lineModel()
        .query(trx)
        .findOne('active_source_key', sourceKey(type, id));
    } catch (e) {
      if (isMissingTableError(e)) return null;
      throw e;
    }
  }

  @OnEvent(events.paymentReceive.onCreating, { suppressErrors: false })
  validateCreate({ paymentReceiveDTO }: IPaymentReceivedCreatingPayload) {
    validatePaymentReceivedAmounts(paymentReceiveDTO as any);
  }

  @OnEvent(events.paymentReceive.onEditing, { suppressErrors: false })
  validateEdit({ paymentReceiveDTO }: IPaymentReceivedEditingPayload) {
    validatePaymentReceivedAmounts(paymentReceiveDTO as any);
  }

  @OnEvent(events.paymentReceive.onEdited, { suppressErrors: false })
  async guardPaymentEdited({
    paymentReceiveId,
    trx,
  }: IPaymentReceivedEditedPayload) {
    const line = await this.findLiveLine(
      'payment_received',
      paymentReceiveId,
      trx,
    );
    if (!line) return;
    const payment = await this.paymentModel()
      .query(trx)
      .findById(paymentReceiveId);
    if (
      !payment ||
      !depositedItemUnchanged(
        line,
        {
          depositAccountId: payment.depositAccountId,
          localAmount: payment.localAmount,
          date: payment.paymentDate,
        },
        await this.depositDate(line.depositId, trx),
      )
    ) {
      throw depositError(BankDepositError.TRANSACTION_DEPOSITED, {
        depositId: line.depositId,
      });
    }
  }

  @OnEvent(events.paymentReceive.onDeleting, { suppressErrors: false })
  async guardPaymentDeleting({
    oldPaymentReceive,
    trx,
  }: IPaymentReceivedDeletingPayload) {
    const line = await this.findLiveLine(
      'payment_received',
      oldPaymentReceive.id,
      trx,
    );
    if (line) {
      throw depositError(BankDepositError.TRANSACTION_DEPOSITED, {
        depositId: line.depositId,
      });
    }
  }

  @OnEvent(events.saleReceipt.onEdited, { suppressErrors: false })
  async guardReceiptEdited({ saleReceipt, trx }: ISaleReceiptEditedPayload) {
    const line = await this.findLiveLine('sale_receipt', saleReceipt.id, trx);
    if (!line) return;
    const receipt = await this.receiptModel()
      .query(trx)
      .findById(saleReceipt.id)
      .withGraphFetched('entries');
    if (
      !receipt ||
      !receipt.closedAt ||
      !depositedItemUnchanged(
        line,
        {
          depositAccountId: receipt.depositAccountId,
          localAmount: receipt.totalLocal,
          date: receipt.receiptDate,
        },
        await this.depositDate(line.depositId, trx),
      )
    ) {
      throw depositError(BankDepositError.TRANSACTION_DEPOSITED, {
        depositId: line.depositId,
      });
    }
  }

  @OnEvent(events.saleReceipt.onDeleting, { suppressErrors: false })
  async guardReceiptDeleting({
    oldSaleReceipt,
    trx,
  }: ISaleReceiptDeletingPayload) {
    const line = await this.findLiveLine(
      'sale_receipt',
      oldSaleReceipt.id,
      trx,
    );
    if (line) {
      throw depositError(BankDepositError.TRANSACTION_DEPOSITED, {
        depositId: line.depositId,
      });
    }
  }
}
