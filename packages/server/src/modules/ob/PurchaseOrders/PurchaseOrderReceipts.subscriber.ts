import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { ExpenseCategory } from '@/modules/Expenses/models/ExpenseCategory.model';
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
  duplicateEntryIds,
  foreignEntryIds,
  fromMilli,
  linesCarryIds,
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
    @Inject(ItemEntry.name)
    private readonly itemEntryModel: TenantModelProxy<typeof ItemEntry>,
    @Inject(ExpenseCategory.name)
    private readonly expenseCategoryModel: TenantModelProxy<
      typeof ExpenseCategory
    >,
  ) {}

  /**
   * The document's lines as saved (inside the engine's transaction), with their entry ids: kept
   * entries keep their id, added ones have a new id.
   */
  private async storedLines(
    type: PoDocumentType,
    documentId: number,
    trx: Knex.Transaction,
    forUpdate = false,
  ): Promise<DocumentLine[]> {
    const query =
      type === 'bill'
        ? this.itemEntryModel()
            .query(trx)
            .where('reference_type', 'Bill')
            .where('reference_id', documentId)
        : this.expenseCategoryModel()
            .query(trx)
            .where('expense_id', documentId);
    const rows: any[] = await (forUpdate ? query.forUpdate() : query);
    return rows
      .map((r, i) =>
        type === 'bill' ? billDocumentLine(r, i) : expenseDocumentLine(r, i),
      )
      .sort((a, b) => a.index - b.index || (a.entryId ?? 0) - (b.entryId ?? 0));
  }

  /**
   * SECURITY: an edit may name its lines by id (so receipts follow them), but only lines of the
   * document being edited. Ids of another bill/expense (or a deleted line) are refused before the
   * engine's upsert runs. Tenants have separate databases, so ids can't reach another tenant.
   * The same id twice is refused too: the upsert would write one line while the document total
   * sums both rows, posting an unbalanced journal.
   * `stored` is the document's lines as read inside this transaction; when absent they are re-read
   * here (locked), so a line deleted concurrently gives a clean 400.
   */
  private async assertOwnEntryIds(
    type: PoDocumentType,
    documentId: number,
    rows: any[] | undefined,
    stored: any[] | undefined,
    trx: Knex.Transaction,
  ) {
    if (!linesCarryIds(rows)) return;
    const duplicates = duplicateEntryIds(rows);
    if (duplicates.length) {
      throw poError(PoError.ENTRIES_IDS_DUPLICATE, { ids: duplicates });
    }
    const ids = Array.isArray(stored)
      ? stored.map((e) => e.id)
      : (await this.storedLines(type, documentId, trx, true)).map(
          (l) => l.entryId!,
        );
    const foreign = foreignEntryIds(rows, ids);
    if (foreign.length) {
      throw poError(PoError.ENTRIES_IDS_NOT_FOUND, { ids: foreign });
    }
  }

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

  /**
   * Re-matches the document's earlier receipts, writes the new ones, recomputes the POs. A draft
   * bill's rows are written too (they link its lines to the PO), but recompute counts only
   * posted documents, so a draft receives nothing and cannot close a PO.
   */
  private async sync(
    dto: any,
    type: PoDocumentType,
    documentId: number,
    trx: Knex.Transaction | undefined,
    rematch: boolean,
  ) {
    if (!trx) return;
    const pending = pendingReceipts.get(dto);
    const byId = linesCarryIds(
      type === 'bill' ? dto?.entries : dto?.categories,
    );
    await this.tolerant(async () => {
      const touched = new Set<number>();
      const docLines =
        rematch || pending ? await this.storedLines(type, documentId, trx) : [];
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
              documentEntryId: r.documentEntryId ?? null,
              documentItemId: r.documentItemId ?? null,
              documentAccountId: r.documentAccountId ?? null,
              quantityMilli: toMilli(r.quantity),
              amountMilli: toMilli(r.amount),
            })),
            docLines.filter((l) => !appended.has(l.index)),
            byId,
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
              Number(old.documentLineIndex) !== k.documentLineIndex ||
              (old.documentEntryId ?? null) !== k.documentEntryId
            ) {
              await this.receiptModel()
                .query(trx)
                .findById(k.id)
                .patch({
                  quantity: fromMilli(k.quantityMilli),
                  amount: fromMilli(k.amountMilli),
                  documentLineIndex: k.documentLineIndex,
                  documentEntryId: k.documentEntryId,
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
              documentEntryId:
                docLines.find((l) => l.index === r.documentLineIndex)
                  ?.entryId ?? null,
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

  // ---- Bills ----

  @OnEvent(events.bill.onCreating, { suppressErrors: false })
  async onBillCreating({ billDTO, trx }: any) {
    await this.lockAndValidate(billDTO, 'bill', Number(billDTO?.vendorId), trx);
  }

  @OnEvent(events.bill.onCreated, { suppressErrors: false })
  async onBillCreated({ bill, billDTO, trx }: any) {
    await this.sync(billDTO, 'bill', bill.id, trx, false);
  }

  /**
   * A draft bill's receipts count only once it is opened (posted): recompute its POs now.
   * Covers PATCH /bills/:id/open and the M7.4b approval path (both use OpenBillService).
   */
  @OnEvent(events.bill.onOpened, { suppressErrors: false })
  async onBillOpened({ bill, trx }: any) {
    if (!trx || !bill?.id) return;
    await this.tolerant(async () => {
      const rows = await this.receiptsOf('bill', bill.id, trx);
      if (rows.length) {
        await this.purchaseOrders.recompute(
          rows.map((r) => r.purchaseOrderId),
          trx,
        );
      }
    });
  }

  @OnEvent(events.bill.onEditing, { suppressErrors: false })
  async onBillEditing({ oldBill, billDTO, trx }: any) {
    Object.defineProperty(billDTO, '__obOldVendorId', {
      value: oldBill?.vendorId,
      enumerable: false,
      configurable: true,
    });
    await this.assertOwnEntryIds(
      'bill',
      oldBill.id,
      billDTO?.entries,
      oldBill?.entries,
      trx,
    );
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
    await this.sync(billDTO, 'bill', bill.id, trx, true);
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
    await this.sync(expenseDTO, 'expense', expenseId, trx, false);
  }

  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  async onExpenseEditing({ oldExpense, expenseDTO, trx }: any) {
    Object.defineProperty(expenseDTO, '__obOldVendorId', {
      value: oldExpense?.payeeId,
      enumerable: false,
      configurable: true,
    });
    await this.assertOwnEntryIds(
      'expense',
      oldExpense.id,
      expenseDTO?.categories,
      // The engine reads oldExpense before its transaction: re-read the lines inside it.
      undefined,
      trx,
    );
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
    await this.sync(expenseDTO, 'expense', expenseId, trx, true);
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
