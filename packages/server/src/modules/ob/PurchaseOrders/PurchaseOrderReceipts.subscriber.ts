import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '@/modules/ob/Void/Void.events';
import { ObPurchaseOrderLine } from './models/ObPurchaseOrderLine.model';
import { ObPurchaseOrderReceipt } from './models/ObPurchaseOrderReceipt.model';
import { PurchaseOrdersService } from './PurchaseOrders.service';
import { pendingReceipts } from './PurchaseOrders.context';
import {
  DocumentLine,
  PoDocumentType,
  PoError,
  billDocumentLine,
  expenseDocumentLine,
  fromMilli,
  poError,
  rematchReceipts,
  toMilli,
  validateLockedReceipts,
} from './PurchaseOrders.utils';

/**
 * Evenbooks M7-3c: keeps purchase order receipts in step with the bills and expenses
 * (checks) that receive them, inside the engine's own transaction.
 */
@Injectable()
export class PurchaseOrderReceiptsSubscriber {
  constructor(
    private readonly purchaseOrders: PurchaseOrdersService,
    @Inject(ObPurchaseOrderLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObPurchaseOrderLine>,
    @Inject(ObPurchaseOrderReceipt.name)
    private readonly receiptModel: TenantModelProxy<
      typeof ObPurchaseOrderReceipt
    >,
  ) {}

  private async tolerant<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      if (isMissingTableError(e)) return undefined;
      throw e;
    }
  }

  private receiptsOf(type: PoDocumentType, id: number, trx: Knex.Transaction) {
    return this.receiptModel()
      .query(trx)
      .where('document_type', type)
      .where('document_id', id);
  }

  /**
   * Locks the POs this save touches (pulled now or received earlier), in id order, and
   * re-checks the pulled lines under the lock.
   */
  private async lockAndValidate(
    dto: any,
    type: PoDocumentType,
    vendorId: number,
    trx: Knex.Transaction,
    documentId?: number,
  ) {
    const pending = pendingReceipts.get(dto);
    const existing = documentId
      ? ((await this.tolerant(async () => {
          const rows = await this.receiptsOf(type, documentId, trx);
          return rows;
        })) ?? [])
      : [];
    if (existing.length) {
      const oldVendor = Number(dto.__obOldVendorId);
      if (oldVendor && oldVendor !== Number(vendorId)) {
        throw poError(PoError.PO_VENDOR_MISMATCH, { documentId });
      }
    }
    const poIds = [
      ...(pending?.receipts || []).map((r) => r.purchaseOrderId),
      ...existing.map((r) => r.purchaseOrderId),
    ];
    if (!poIds.length) return;
    const pos = await this.purchaseOrders.lockPurchaseOrders(poIds, trx);
    if (!pending) return;
    const lines = await this.lineModel()
      .query(trx)
      .whereIn(
        'id',
        pending.receipts.map((r) => r.purchaseOrderLineId),
      );
    validateLockedReceipts(
      pending.receipts,
      new Map(pos.map((p) => [p.id, p])),
      new Map(
        lines.map((l) => [
          l.id,
          {
            id: l.id,
            purchaseOrderId: l.purchaseOrderId,
            itemId: l.itemId ?? null,
            accountId: l.accountId ?? null,
            closed: Boolean(l.closed),
          },
        ]),
      ),
      vendorId,
    );
  }

  /** Re-matches the document's earlier receipts, writes the new ones, recomputes the POs. */
  private async sync(
    dto: any,
    type: PoDocumentType,
    documentId: number,
    docLines: DocumentLine[],
    trx: Knex.Transaction | undefined,
    rematch: boolean,
  ) {
    if (!trx) return;
    const pending = pendingReceipts.get(dto);
    await this.tolerant(async () => {
      const touched = new Set<number>();
      if (rematch) {
        const existing = await this.receiptsOf(type, documentId, trx);
        if (existing.length) {
          const appended = new Set(
            (pending?.receipts || []).map((r) => r.documentLineIndex),
          );
          const result = rematchReceipts(
            type,
            existing.map((r) => ({
              id: r.id,
              purchaseOrderLineId: r.purchaseOrderLineId,
              documentLineIndex: r.documentLineIndex,
              documentItemId: r.documentItemId ?? null,
              documentAccountId: r.documentAccountId ?? null,
              quantityMilli: toMilli(r.quantity),
              amountMilli: toMilli(r.amount),
            })),
            docLines.filter((l) => !appended.has(l.index)),
          );
          existing.forEach((r) => touched.add(r.purchaseOrderId));
          if (result.remove.length) {
            await this.receiptModel()
              .query(trx)
              .whereIn('id', result.remove)
              .delete();
          }
          for (const k of result.keep) {
            const old = existing.find((r) => r.id === k.id)!;
            if (
              toMilli(old.quantity) !== k.quantityMilli ||
              toMilli(old.amount) !== k.amountMilli ||
              Number(old.documentLineIndex) !== k.documentLineIndex
            ) {
              await this.receiptModel()
                .query(trx)
                .findById(k.id)
                .patch({
                  quantity: fromMilli(k.quantityMilli),
                  amount: fromMilli(k.amountMilli),
                  documentLineIndex: k.documentLineIndex,
                } as any);
            }
          }
        }
      }
      if (pending) {
        for (const r of pending.receipts) {
          touched.add(r.purchaseOrderId);
          await this.receiptModel()
            .query(trx)
            .insert({
              purchaseOrderId: r.purchaseOrderId,
              purchaseOrderLineId: r.purchaseOrderLineId,
              documentType: type,
              documentId,
              documentLineIndex: r.documentLineIndex,
              documentItemId: r.documentItemId,
              documentAccountId: r.documentAccountId,
              quantity: fromMilli(r.quantityMilli),
              amount: fromMilli(r.amountMilli),
            } as any);
        }
        pendingReceipts.delete(dto);
      }
      if (touched.size) await this.purchaseOrders.recompute([...touched], trx);
    });
  }

  /** The document no longer receives anything (deleted or voided). */
  private async removeAll(
    type: PoDocumentType,
    documentId: number,
    trx: Knex.Transaction,
  ) {
    await this.tolerant(async () => {
      const existing = await this.receiptsOf(type, documentId, trx);
      if (!existing.length) return;
      const poIds = existing.map((r) => r.purchaseOrderId);
      await this.purchaseOrders.lockPurchaseOrders(poIds, trx);
      await this.receiptModel()
        .query(trx)
        .whereIn(
          'id',
          existing.map((r) => r.id),
        )
        .delete();
      await this.purchaseOrders.recompute(poIds, trx);
    });
  }

  private billLines = (dto: any) =>
    ((dto?.entries || []) as any[]).map((e, i) => billDocumentLine(e, i));
  private expenseLines = (dto: any) =>
    ((dto?.categories || []) as any[]).map((c, i) => expenseDocumentLine(c, i));

  // ---- Bills ----

  @OnEvent(events.bill.onCreating, { suppressErrors: false })
  async onBillCreating({ billDTO, trx }: any) {
    await this.lockAndValidate(billDTO, 'bill', Number(billDTO?.vendorId), trx);
  }

  @OnEvent(events.bill.onCreated, { suppressErrors: false })
  async onBillCreated({ bill, billDTO, trx }: any) {
    await this.sync(
      billDTO,
      'bill',
      bill.id,
      this.billLines(billDTO),
      trx,
      false,
    );
  }

  @OnEvent(events.bill.onEditing, { suppressErrors: false })
  async onBillEditing({ oldBill, billDTO, trx }: any) {
    Object.defineProperty(billDTO, '__obOldVendorId', {
      value: oldBill?.vendorId,
      enumerable: false,
      configurable: true,
    });
    await this.lockAndValidate(
      billDTO,
      'bill',
      Number(billDTO?.vendorId),
      trx,
      oldBill.id,
    );
  }

  @OnEvent(events.bill.onEdited, { suppressErrors: false })
  async onBillEdited({ bill, billDTO, trx }: any) {
    await this.sync(
      billDTO,
      'bill',
      bill.id,
      this.billLines(billDTO),
      trx,
      true,
    );
  }

  @OnEvent(events.bill.onDeleting, { suppressErrors: false })
  async onBillDeleting({ oldBill, trx }: any) {
    await this.removeAll('bill', oldBill.id, trx);
  }

  // ---- Expenses (and checks) ----

  @OnEvent(events.expenses.onCreating, { suppressErrors: false })
  async onExpenseCreating({ expenseDTO, trx }: any) {
    await this.lockAndValidate(
      expenseDTO,
      'expense',
      Number(expenseDTO?.payeeId),
      trx,
    );
  }

  @OnEvent(events.expenses.onCreated, { suppressErrors: false })
  async onExpenseCreated({ expenseId, expenseDTO, trx }: any) {
    await this.sync(
      expenseDTO,
      'expense',
      expenseId,
      this.expenseLines(expenseDTO),
      trx,
      false,
    );
  }

  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  async onExpenseEditing({ oldExpense, expenseDTO, trx }: any) {
    Object.defineProperty(expenseDTO, '__obOldVendorId', {
      value: oldExpense?.payeeId,
      enumerable: false,
      configurable: true,
    });
    await this.lockAndValidate(
      expenseDTO,
      'expense',
      Number(expenseDTO?.payeeId),
      trx,
      oldExpense.id,
    );
  }

  @OnEvent(events.expenses.onEdited, { suppressErrors: false })
  async onExpenseEdited({ expenseId, expenseDTO, trx }: any) {
    await this.sync(
      expenseDTO,
      'expense',
      expenseId,
      this.expenseLines(expenseDTO),
      trx,
      true,
    );
  }

  @OnEvent(events.expenses.onDeleting, { suppressErrors: false })
  async onExpenseDeleting({ oldExpense, trx }: any) {
    await this.removeAll('expense', oldExpense.id, trx);
  }

  /** A1: a voided bill/expense receives nothing; its POs re-open. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onVoided({ descriptor, documentId, trx }: ObDocumentVoidedPayload) {
    const type =
      descriptor?.type === 'Bill'
        ? 'bill'
        : descriptor?.type === 'Expense'
          ? 'expense'
          : null;
    if (!type) return;
    await this.removeAll(type, documentId, trx);
  }
}
