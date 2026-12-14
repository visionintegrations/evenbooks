import { Inject, Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { ValidationPipe } from '@/common/pipes/ClassValidation.pipe';
import { BillsApplication } from '@/modules/Bills/Bills.application';
import { ExpensesApplication } from '@/modules/Expenses/ExpensesApplication.service';
import { CreateBillDto, EditBillDto } from '@/modules/Bills/dtos/Bill.dto';
import {
  CreateExpenseDto,
  EditExpenseDto,
} from '@/modules/Expenses/dtos/Expense.dto';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { Item } from '@/modules/Items/models/Item';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ObPurchaseOrder } from './models/ObPurchaseOrder.model';
import { ObPurchaseOrderLine } from './models/ObPurchaseOrderLine.model';
import { ObPurchaseOrderReceipt } from './models/ObPurchaseOrderReceipt.model';
import { pendingReceipts } from './PurchaseOrders.context';
import {
  PoDocumentType,
  PoError,
  PoForReceipt,
  PoLineForReceipt,
  ReceiveRequest,
  billDocumentLine,
  expenseDocumentLine,
  rematchReceipts,
  lineStateFromRow,
  linesCarryIds,
  parseTracking,
  planReceipts,
  poError,
  toMilli,
} from './PurchaseOrders.utils';

/**
 * Evenbooks M7-3c: bill and expense (check) create/edit that receives purchase order lines.
 * Same shape as the B3 invoice wrapper: the lines are appended here, the engine's own
 * service saves the document (no outer transaction), and PurchaseOrderReceiptsSubscriber
 * writes the receipts inside the engine's transaction.
 */
@Injectable()
export class PurchaseOrderReceiptsService {
  private readonly pipe = new ValidationPipe();

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly bills: BillsApplication,
    private readonly tenancyContext: TenancyContext,
    @Inject(ObPurchaseOrder.name)
    private readonly poModel: TenantModelProxy<typeof ObPurchaseOrder>,
    @Inject(ObPurchaseOrderLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObPurchaseOrderLine>,
    @Inject(ObPurchaseOrderReceipt.name)
    private readonly receiptModel: TenantModelProxy<
      typeof ObPurchaseOrderReceipt
    >,
    @Inject(Vendor.name)
    private readonly vendorModel: TenantModelProxy<typeof Vendor>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  private async expenses(): Promise<ExpensesApplication> {
    try {
      return this.moduleRef.get(ExpensesApplication, { strict: false });
    } catch {
      return this.moduleRef.resolve(
        ExpensesApplication,
        ContextIdFactory.create(),
        { strict: false },
      );
    }
  }

  private async plan(
    documentType: PoDocumentType,
    rows: any[],
    requests: ReceiveRequest[],
    vendorId: number,
    currencyCode: string,
  ) {
    const lineIds = requests.map((r) => Number(r?.purchaseOrderLineId));
    const lines = lineIds.length
      ? await this.lineModel().query().whereIn('id', lineIds)
      : [];
    const poIds = [...new Set(lines.map((l) => l.purchaseOrderId))];
    const pos = poIds.length
      ? await this.poModel().query().whereIn('id', poIds)
      : [];
    const itemIds = [
      ...new Set(lines.map((l) => Number(l.itemId)).filter(Boolean)),
    ];
    const accountIds = [
      ...new Set(lines.map((l) => Number(l.accountId)).filter(Boolean)),
    ];
    const items = itemIds.length
      ? await this.itemModel().query().whereIn('id', itemIds)
      : [];
    const accounts = accountIds.length
      ? await this.accountModel().query().whereIn('id', accountIds)
      : [];
    const lastIndex = rows.reduce(
      (m, e, i) => Math.max(m, Number(e?.index) || i + 1),
      0,
    );
    return planReceipts(
      requests,
      new Map<number, PoForReceipt>(
        pos.map((p) => [
          p.id,
          {
            id: p.id,
            vendorId: p.vendorId,
            currencyCode: p.currencyCode,
            status: p.status,
          },
        ]),
      ),
      new Map<number, PoLineForReceipt>(
        lines.map((l) => [
          l.id,
          {
            ...lineStateFromRow(l),
            id: l.id,
            purchaseOrderId: l.purchaseOrderId,
            accountId: l.accountId ?? null,
            itemId: l.itemId ?? null,
            description: l.description ?? null,
            rateMilli: toMilli(l.rate),
            billable: Boolean(l.billable),
            billableCustomerId: l.billableCustomerId ?? null,
            trackingCategories: parseTracking(l.trackingCategories),
          },
        ]),
      ),
      {
        documentType,
        vendorId,
        currencyCode,
        inventoryItemIds: new Set(
          items.filter((i: any) => i.type === 'inventory').map((i) => i.id),
        ),
        itemCostAccounts: new Map(
          items.map((i: any) => [i.id, i.costAccountId ?? null]),
        ),
        itemNames: new Map(items.map((i: any) => [i.id, i.name])),
        accountNames: new Map(accounts.map((a: any) => [a.id, a.name])),
      },
      lastIndex,
    );
  }

  /**
   * Whether an edit body would change or remove the document's existing receipts (the
   * same re-match the subscriber runs), so the controller can require PO rights.
   */
  public async editChangesReceipts(
    type: PoDocumentType,
    documentId: number,
    body: Record<string, any>,
  ): Promise<boolean> {
    const existing = await this.receiptModel()
      .query()
      .where('document_type', type)
      .where('document_id', documentId);
    if (!existing.length) return false;
    const rows: any[] =
      (type === 'bill' ? body?.entries : body?.categories) || [];
    const docLines = rows.map((r, i) =>
      type === 'bill' ? billDocumentLine(r, i) : expenseDocumentLine(r, i),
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
      docLines,
      linesCarryIds(rows),
    );
    if (result.remove.length) return true;
    return result.keep.some((k) => {
      const old = existing.find((r) => r.id === k.id)!;
      return (
        toMilli(old.quantity) !== k.quantityMilli ||
        toMilli(old.amount) !== k.amountMilli
      );
    });
  }

  private requestsOf(body: Record<string, any>): ReceiveRequest[] {
    const list = body?.purchaseOrderLines;
    return Array.isArray(list) ? list : [];
  }

  /** The PO vendor when the expense names no payee and every PO line shares a vendor. */
  private async defaultPayee(requests: ReceiveRequest[]) {
    if (!requests.length) return null;
    const lines = await this.lineModel()
      .query()
      .whereIn(
        'id',
        requests.map((r) => Number(r?.purchaseOrderLineId)),
      );
    const poIds = [...new Set(lines.map((l) => l.purchaseOrderId))];
    if (!poIds.length) return null;
    const pos = await this.poModel().query().whereIn('id', poIds);
    const vendors = [...new Set(pos.map((p) => p.vendorId))];
    return vendors.length === 1 ? vendors[0] : null;
  }

  private async buildBill<T extends object>(
    body: Record<string, any>,
    metatype: new () => T,
  ) {
    const { purchaseOrderLines: _ignored, ...rest } = body || {};
    const requests = this.requestsOf(body);
    let entries: any[] = Array.isArray(rest.entries) ? [...rest.entries] : [];
    let planned: Awaited<ReturnType<typeof this.plan>> = [];
    if (requests.length) {
      const vendorId = Number(rest.vendorId);
      const vendor = vendorId
        ? await this.vendorModel().query().findById(vendorId)
        : null;
      if (!vendor) throw poError(PoError.PO_VENDOR_NOT_FOUND);
      planned = await this.plan(
        'bill',
        entries,
        requests,
        vendorId,
        (vendor as any).currencyCode,
      );
      entries = [...entries, ...planned.map((p) => p.row)];
    }
    const dto = (await this.pipe.transform(
      { ...rest, entries },
      { type: 'body', metatype },
    )) as T;
    if (planned.length) {
      pendingReceipts.set(dto, {
        documentType: 'bill',
        vendorId: Number(rest.vendorId),
        receipts: planned.map((p) => p.receipt),
        appendedCount: planned.length,
      });
    }
    return { dto, lineIds: planned.map((p) => p.receipt.purchaseOrderLineId) };
  }

  private async buildExpense<T extends object>(
    body: Record<string, any>,
    metatype: new () => T,
  ) {
    const { purchaseOrderLines: _ignored, ...rest } = body || {};
    const requests = this.requestsOf(body);
    let categories: any[] = Array.isArray(rest.categories)
      ? [...rest.categories]
      : [];
    let planned: Awaited<ReturnType<typeof this.plan>> = [];
    if (requests.length) {
      if (!rest.payeeId) {
        const payee = await this.defaultPayee(requests);
        if (payee) rest.payeeId = payee;
      }
      const meta = await this.tenancyContext.getTenantMetadata();
      const currencyCode = rest.currencyCode || (meta as any)?.baseCurrency;
      planned = await this.plan(
        'expense',
        categories,
        requests,
        Number(rest.payeeId),
        currencyCode,
      );
      categories = [...categories, ...planned.map((p) => p.row)];
    }
    const dto = (await this.pipe.transform(
      { ...rest, categories },
      { type: 'body', metatype },
    )) as T;
    if (planned.length) {
      pendingReceipts.set(dto, {
        documentType: 'expense',
        vendorId: Number(rest.payeeId),
        receipts: planned.map((p) => p.receipt),
        appendedCount: planned.length,
      });
    }
    return { dto, lineIds: planned.map((p) => p.receipt.purchaseOrderLineId) };
  }

  public async createBill(body: Record<string, any>) {
    const { dto, lineIds } = await this.buildBill(body, CreateBillDto);
    const bill = await this.bills.createBill(dto as CreateBillDto);
    return { id: bill.id, purchaseOrderLineIds: lineIds };
  }

  public async editBill(id: number, body: Record<string, any>) {
    const { dto, lineIds } = await this.buildBill(body, EditBillDto);
    await this.bills.editBill(id, dto as EditBillDto);
    return { id, purchaseOrderLineIds: lineIds };
  }

  public async createExpense(body: Record<string, any>) {
    const { dto, lineIds } = await this.buildExpense(body, CreateExpenseDto);
    const app = await this.expenses();
    const expense = await app.createExpense(dto as CreateExpenseDto);
    return { id: expense.id, purchaseOrderLineIds: lineIds };
  }

  public async editExpense(id: number, body: Record<string, any>) {
    const { dto, lineIds } = await this.buildExpense(body, EditExpenseDto);
    const app = await this.expenses();
    await app.editExpense(id, dto as EditExpenseDto);
    return { id, purchaseOrderLineIds: lineIds };
  }
}
