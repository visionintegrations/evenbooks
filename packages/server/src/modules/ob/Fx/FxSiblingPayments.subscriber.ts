import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { PaymentReceivedGLEntries } from '@/modules/PaymentReceived/commands/PaymentReceivedGLEntries';
import { BillPaymentGLEntries } from '@/modules/BillPayments/commands/BillPaymentGLEntries';
import { FxSettlementKind, siblingPaymentIds } from './fx-other-payments';

type Rewriter = {
  rewritePaymentGLEntries: (
    id: number,
    trx?: Knex.Transaction,
  ) => Promise<void>;
};

const docIdsOf = (key: 'invoiceId' | 'billId', ...payments: any[]) =>
  payments.flatMap((p) => (p?.entries ?? []).map((e: any) => Number(e?.[key])));

/**
 * Evenbooks M8-FX R3: which payment of a foreign invoice or bill is the final
 * one (and takes the remaining home balance) depends on the other payments.
 * When a payment is created, edited or deleted, the GL of the other payments
 * on the same documents is written again so the relief stays exact and the
 * A/R or A/P of a fully settled document stays at 0.00 home.
 */
@Injectable()
export class FxSiblingPaymentsSubscriber {
  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  private rewriter(kind: FxSettlementKind): Rewriter {
    const token =
      kind === 'receive' ? PaymentReceivedGLEntries : BillPaymentGLEntries;
    return this.moduleRef.get<Rewriter>(token as any, { strict: false });
  }

  /** Re-posts the GL of the other payments on the given documents. */
  async repostSiblings(
    kind: FxSettlementKind,
    paymentId: number,
    docIds: number[],
    trx?: Knex.Transaction,
  ): Promise<number[]> {
    const knex = trx ?? this.tenantKnex();
    const siblings = await siblingPaymentIds(knex, kind, paymentId, docIds);
    if (siblings.length === 0) return siblings;
    const rewriter = this.rewriter(kind);
    for (const id of siblings) {
      await rewriter.rewritePaymentGLEntries(id, trx);
    }
    return siblings;
  }

  @OnEvent(events.paymentReceive.onCreated)
  async onPaymentReceivedCreated({ paymentReceive, trx }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceive?.id,
      docIdsOf('invoiceId', paymentReceive),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onEdited)
  async onPaymentReceivedEdited({
    paymentReceiveId,
    paymentReceive,
    oldPaymentReceive,
    trx,
  }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceiveId ?? paymentReceive?.id,
      docIdsOf('invoiceId', paymentReceive, oldPaymentReceive),
      trx,
    );
  }

  @OnEvent(events.paymentReceive.onDeleted)
  async onPaymentReceivedDeleted({
    paymentReceiveId,
    oldPaymentReceive,
    trx,
  }: any) {
    await this.repostSiblings(
      'receive',
      paymentReceiveId,
      docIdsOf('invoiceId', oldPaymentReceive),
      trx,
    );
  }

  @OnEvent(events.billPayment.onCreated)
  async onBillPaymentCreated({ billPayment, trx }: any) {
    await this.repostSiblings(
      'pay',
      billPayment?.id,
      docIdsOf('billId', billPayment),
      trx,
    );
  }

  @OnEvent(events.billPayment.onEdited)
  async onBillPaymentEdited({
    billPaymentId,
    billPayment,
    oldBillPayment,
    trx,
  }: any) {
    await this.repostSiblings(
      'pay',
      billPaymentId ?? billPayment?.id,
      docIdsOf('billId', billPayment, oldBillPayment),
      trx,
    );
  }

  @OnEvent(events.billPayment.onDeleted)
  async onBillPaymentDeleted({ billPaymentId, oldBillPayment, trx }: any) {
    await this.repostSiblings(
      'pay',
      billPaymentId,
      docIdsOf('billId', oldBillPayment),
      trx,
    );
  }
}
