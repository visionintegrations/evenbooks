import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { Customer } from '@/modules/Customers/models/Customer';
import { Item } from '@/modules/Items/models/Item';
import { Account } from '@/modules/Accounts/models/Account.model';
import { Bill } from '@/modules/Bills/models/Bill';
import { Expense } from '@/modules/Expenses/models/Expense.model';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { transactionIncrement } from '@/utils/transaction-increment';
import { ObPurchaseOrder } from './models/ObPurchaseOrder.model';
import { ObPurchaseOrderLine } from './models/ObPurchaseOrderLine.model';
import { ObPurchaseOrderReceipt } from './models/ObPurchaseOrderReceipt.model';
import {
  ExistingPoLine,
  NormalisedPoLine,
  PO_DEFAULT_NEXT_NUMBER,
  PO_SETTINGS_GROUP,
  PoDocumentType,
  PoError,
  fromMilli,
  lineReceived,
  lineRemainingMilli,
  lineStateFromRow,
  normalisePoLines,
  parseTracking,
  poError,
  poStatus,
  poTotalMilli,
  receiptCounts,
  sumReceipts,
  toMilli,
  validatePoEdit,
} from './PurchaseOrders.utils';
import {
  GetPurchaseOrdersQueryDto,
  OpenPurchaseOrdersQueryDto,
  PurchaseOrderDto,
} from './dtos/PurchaseOrder.dto';

const asBool = (v: unknown, dflt: boolean) =>
  v === undefined || v === null || v === ''
    ? dflt
    : v === true || v === 1 || v === '1' || v === 'true';

export const isDuplicateKey = (e: any) =>
  e?.code === 'ER_DUP_ENTRY' ||
  e?.nativeError?.code === 'ER_DUP_ENTRY' ||
  e?.name === 'UniqueViolationError';

/** Attempts for an auto-numbered create that loses a race for its number. */
const PO_AUTO_NUMBER_ATTEMPTS = 5;
const isDeadlock = (e: any) =>
  e?.code === 'ER_LOCK_DEADLOCK' || e?.nativeError?.code === 'ER_LOCK_DEADLOCK';

/**
 * Evenbooks M7-3c: purchase orders. A PO is a non-posting document: nothing here writes
 * to the ledger, items_entries or inventory_transactions.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly auditLog: AuditLogService,
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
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
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(Expense.name)
    private readonly expenseModel: TenantModelProxy<typeof Expense>,
  ) {}

  // ------------------------------------------------------------ serialise

  private serializeLine(l: ObPurchaseOrderLine) {
    const state = lineStateFromRow(l);
    return {
      id: l.id,
      index: l.index,
      lineType: l.lineType,
      accountId: l.accountId ?? null,
      itemId: l.itemId ?? null,
      description: l.description ?? null,
      quantity: Number(l.quantity),
      rate: Number(l.rate),
      amount: Number(l.amount),
      billable: Boolean(l.billable),
      billableCustomerId: l.billableCustomerId ?? null,
      trackingCategories: parseTracking(l.trackingCategories),
      receivedQuantity: Number(l.receivedQuantity),
      receivedAmount: Number(l.receivedAmount),
      closed: Boolean(l.closed),
      received: lineReceived(state),
      remaining: fromMilli(lineRemainingMilli(state)),
    };
  }

  private serialize(po: ObPurchaseOrder, vendorName?: string | null) {
    return {
      id: po.id,
      poNumber: po.poNumber,
      vendorId: po.vendorId,
      vendorName: vendorName ?? null,
      poDate: moment(po.poDate).format('YYYY-MM-DD'),
      shipToCustomerId: po.shipToCustomerId ?? null,
      shippingAddress: po.shippingAddress ?? null,
      shipVia: po.shipVia ?? null,
      vendorMessage: po.vendorMessage ?? null,
      memo: po.memo ?? null,
      currencyCode: po.currencyCode,
      exchangeRate: Number(po.exchangeRate),
      total: Number(po.total),
      status: po.status,
      closedManually: Boolean(po.closedManuallyAt),
      closedManuallyAt: po.closedManuallyAt ?? null,
      lines: (po.lines || [])
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((l) => this.serializeLine(l)),
    };
  }

  private async vendorNames(ids: number[]) {
    const unique = [...new Set(ids)].filter(Boolean);
    if (!unique.length) return new Map<number, string>();
    const rows = await this.vendorModel().query().whereIn('id', unique);
    return new Map<number, string>(rows.map((r: any) => [r.id, r.displayName]));
  }

  // ------------------------------------------------------------ read

  public async getList(query: GetPurchaseOrdersQueryDto) {
    const page = query.page || 1;
    const pageSize = Math.min(query.pageSize || 50, 200);
    const result = await this.poModel()
      .query()
      .onBuild((q) => {
        if (query.vendorId) q.where('vendor_id', query.vendorId);
        if (query.status) q.where('status', query.status);
        if (query.fromDate) q.where('po_date', '>=', query.fromDate);
        if (query.toDate) q.where('po_date', '<=', query.toDate);
      })
      .withGraphFetched('lines')
      .orderBy([
        { column: 'po_date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .page(page - 1, pageSize);
    const names = await this.vendorNames(result.results.map((p) => p.vendorId));
    return {
      data: result.results.map((p) => this.serialize(p, names.get(p.vendorId))),
      pagination: { page, pageSize, total: result.total },
    };
  }

  public async getOne(id: number) {
    const po = await this.poModel()
      .query()
      .findById(id)
      .withGraphFetched('lines');
    if (!po) throw poError(PoError.PO_NOT_FOUND, { id });
    const names = await this.vendorNames([po.vendorId]);
    const receipts = await this.receiptModel()
      .query()
      .where('purchase_order_id', id);
    return {
      ...this.serialize(po, names.get(po.vendorId)),
      linkedDocuments: await this.linkedDocuments(receipts),
    };
  }

  /** Bills/expenses that received the PO, with their numbers for display. */
  private async linkedDocuments(receipts: ObPurchaseOrderReceipt[]) {
    const billIds = [
      ...new Set(
        receipts
          .filter((r) => r.documentType === 'bill')
          .map((r) => r.documentId),
      ),
    ];
    const expenseIds = [
      ...new Set(
        receipts
          .filter((r) => r.documentType === 'expense')
          .map((r) => r.documentId),
      ),
    ];
    const bills = billIds.length
      ? await this.billModel().query().whereIn('id', billIds)
      : [];
    const expenses = expenseIds.length
      ? await this.expenseModel().query().whereIn('id', expenseIds)
      : [];
    const sumFor = (type: PoDocumentType, id: number) =>
      fromMilli(
        receipts
          .filter((r) => r.documentType === type && r.documentId === id)
          .reduce((s, r) => s + toMilli(r.amount), 0),
      );
    return [
      ...bills.map((b: any) => ({
        documentType: 'bill' as const,
        documentId: b.id,
        documentNumber: b.billNumber ?? null,
        date: b.billDate ? moment(b.billDate).format('YYYY-MM-DD') : null,
        // A draft bill is linked but has received nothing yet.
        draft: !b.openedAt,
        receivedAmount: b.openedAt ? sumFor('bill', b.id) : 0,
      })),
      ...expenses.map((e: any) => ({
        documentType: 'expense' as const,
        documentId: e.id,
        documentNumber: e.referenceNo ?? null,
        date: e.paymentDate ? moment(e.paymentDate).format('YYYY-MM-DD') : null,
        receivedAmount: sumFor('expense', e.id),
      })),
    ];
  }

  /** POs linked to a bill or expense ("Linked: PO 1004" on its header). */
  public async linkedPurchaseOrders(type: PoDocumentType, documentId: number) {
    const receipts = await this.receiptModel()
      .query()
      .where('document_type', type)
      .where('document_id', documentId);
    const ids = [...new Set(receipts.map((r) => r.purchaseOrderId))];
    if (!ids.length) return { data: [] };
    const pos = await this.poModel().query().whereIn('id', ids).orderBy('id');
    return {
      data: pos.map((p) => ({
        id: p.id,
        poNumber: p.poNumber,
        status: p.status,
        lines: receipts
          .filter((r) => r.purchaseOrderId === p.id)
          .map((r) => ({
            purchaseOrderLineId: r.purchaseOrderLineId,
            documentLineIndex: r.documentLineIndex,
            quantity: Number(r.quantity),
            amount: Number(r.amount),
          })),
      })),
    };
  }

  /** Open lines of open POs: ordered, received and remaining. */
  public async openPurchaseOrdersReport(query: OpenPurchaseOrdersQueryDto) {
    const pos = await this.poModel()
      .query()
      .where('status', 'open')
      .onBuild((q) => {
        if (query.vendorId) q.where('vendor_id', query.vendorId);
        if (query.fromDate) q.where('po_date', '>=', query.fromDate);
        if (query.toDate) q.where('po_date', '<=', query.toDate);
      })
      .withGraphFetched('lines')
      .orderBy([
        { column: 'po_date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
    const names = await this.vendorNames(pos.map((p) => p.vendorId));
    const rows: any[] = [];
    let openTotalMilli = 0;
    for (const po of pos) {
      const lines = (po.lines || []).slice().sort((a, b) => a.index - b.index);
      for (const l of lines) {
        const state = lineStateFromRow(l);
        if (state.closed || lineReceived(state)) continue;
        const remainingMilli = lineRemainingMilli(state);
        const openAmountMilli =
          l.lineType === 'item'
            ? Math.max(0, toMilli(l.amount) - toMilli(l.receivedAmount))
            : remainingMilli;
        openTotalMilli += openAmountMilli;
        rows.push({
          purchaseOrderId: po.id,
          poNumber: po.poNumber,
          poDate: moment(po.poDate).format('YYYY-MM-DD'),
          vendorId: po.vendorId,
          vendorName: names.get(po.vendorId) ?? null,
          lineId: l.id,
          lineType: l.lineType,
          itemId: l.itemId ?? null,
          accountId: l.accountId ?? null,
          description: l.description ?? null,
          orderedQuantity: l.lineType === 'item' ? Number(l.quantity) : null,
          receivedQuantity:
            l.lineType === 'item' ? Number(l.receivedQuantity) : null,
          remainingQuantity:
            l.lineType === 'item' ? fromMilli(remainingMilli) : null,
          orderedAmount: Number(l.amount),
          receivedAmount: Number(l.receivedAmount),
          openAmount: fromMilli(openAmountMilli),
          currencyCode: po.currencyCode,
        });
      }
    }
    return {
      query: {
        fromDate: query.fromDate ?? null,
        toDate: query.toDate ?? null,
        vendorId: query.vendorId ?? null,
      },
      rows,
      total: { openAmount: fromMilli(openTotalMilli) },
    };
  }

  // ------------------------------------------------------------ write

  private async refs(dto: PurchaseOrderDto) {
    const lines = Array.isArray(dto.lines) ? dto.lines : [];
    const accountIds = [
      ...new Set(lines.map((l) => Number(l.accountId)).filter(Boolean)),
    ];
    const itemIds = [
      ...new Set(lines.map((l) => Number(l.itemId)).filter(Boolean)),
    ];
    const customerIds = [
      ...new Set(
        lines
          .map((l) => Number(l.billableCustomerId))
          .concat(Number(dto.shipToCustomerId))
          .filter(Boolean),
      ),
    ];
    const [accounts, items, customers] = await Promise.all([
      accountIds.length
        ? this.accountModel().query().whereIn('id', accountIds)
        : [],
      itemIds.length ? this.itemModel().query().whereIn('id', itemIds) : [],
      customerIds.length
        ? this.customerModel().query().whereIn('id', customerIds)
        : [],
    ]);
    return {
      accountIds: new Set(accounts.map((a: any) => a.id)),
      itemIds: new Set(
        items.filter((i: any) => i.purchasable !== false).map((i: any) => i.id),
      ),
      customerIds: new Set(
        customers
          .filter(
            (c: any) => !c.contactService || c.contactService === 'customer',
          )
          .map((c: any) => c.id),
      ),
    };
  }

  private async prepare(dto: PurchaseOrderDto) {
    const vendor = await this.vendorModel()
      .query()
      .findById(Number(dto.vendorId));
    if (!vendor || (vendor as any).contactService !== 'vendor') {
      throw poError(PoError.PO_VENDOR_NOT_FOUND);
    }
    const refs = await this.refs(dto);
    if (
      dto.shipToCustomerId &&
      !refs.customerIds.has(Number(dto.shipToCustomerId))
    ) {
      throw poError(PoError.PO_LINE_INVALID, { reason: 'ship_to_customer_id' });
    }
    const lines = normalisePoLines(dto.lines as any, refs);
    const text = (v: unknown, max?: number) => {
      if (typeof v !== 'string' || !v.trim()) return null;
      return max ? v.trim().slice(0, max) : v.trim();
    };
    return {
      header: {
        vendorId: vendor.id,
        poDate: moment(dto.poDate).format('YYYY-MM-DD'),
        shipToCustomerId: dto.shipToCustomerId
          ? Number(dto.shipToCustomerId)
          : null,
        shippingAddress: text(dto.shippingAddress),
        shipVia: text(dto.shipVia, 100),
        vendorMessage: text(dto.vendorMessage),
        memo: text(dto.memo),
        currencyCode: (vendor as any).currencyCode,
        exchangeRate:
          dto.exchangeRate && dto.exchangeRate > 0 ? dto.exchangeRate : 1,
        total: fromMilli(poTotalMilli(lines)),
      },
      lines,
      poNumber: text(dto.poNumber, 50),
    };
  }

  private lineRow(l: NormalisedPoLine) {
    return {
      index: l.index,
      lineType: l.lineType,
      accountId: l.accountId,
      itemId: l.itemId,
      description: l.description,
      quantity: fromMilli(l.quantityMilli),
      rate: fromMilli(l.rateMilli),
      amount: fromMilli(l.amountMilli),
      billable: l.billable,
      billableCustomerId: l.billableCustomerId,
      trackingCategories: l.trackingCategories.length
        ? JSON.stringify(l.trackingCategories)
        : null,
    };
  }

  /** Next number from settings group `ob_purchase_orders` (auto-increment is on by default). */
  private async assignNumber(
    typed: string | null,
    trx: Knex.Transaction,
    excludeId?: number,
  ): Promise<string> {
    const exists = async (n: string) =>
      Boolean(
        await this.poModel()
          .query(trx)
          .where('po_number', n)
          .onBuild((q) => {
            if (excludeId) q.whereNot('id', excludeId);
          })
          .first(),
      );
    if (typed) {
      if (await exists(typed)) throw poError(PoError.PO_NUMBER_EXISTS);
      return typed;
    }
    const store = await this.settingsStore(trx);
    const read = (key: string, d: unknown) =>
      store.get({ group: PO_SETTINGS_GROUP, key }, d);
    if (!asBool(read('auto_increment', undefined), true)) {
      throw poError(PoError.PO_NUMBER_REQUIRED);
    }
    const prefix = String(read('number_prefix', '') ?? '');
    let next = String(read('next_number', '') || PO_DEFAULT_NEXT_NUMBER);
    // Skip numbers typed by hand earlier.
    for (let i = 0; i < 1000 && (await exists(`${prefix}${next}`)); i++) {
      next = transactionIncrement(next);
    }
    store.set({
      group: PO_SETTINGS_GROUP,
      key: 'next_number',
      value: transactionIncrement(next),
    });
    await store.save(trx);
    return `${prefix}${next}`;
  }

  public async create(dto: PurchaseOrderDto) {
    const { header, lines, poNumber } = await this.prepare(dto);
    // An auto-assigned number can race a simultaneous create (the setting is read without
    // a lock): retry with the next free number. A typed number fails straight away.
    const attempts = poNumber ? 1 : PO_AUTO_NUMBER_ATTEMPTS;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.createOnce(header, lines, poNumber);
      } catch (e) {
        const duplicate =
          isDuplicateKey(e) ||
          isDeadlock(e) ||
          (e as any)?.errorType === PoError.PO_NUMBER_EXISTS;
        if (duplicate && attempt < attempts) continue;
        throw e;
      }
    }
  }

  private async createOnce(
    header: Awaited<ReturnType<PurchaseOrdersService['prepare']>>['header'],
    lines: NormalisedPoLine[],
    poNumber: string | null,
  ) {
    let id: number;
    try {
      id = await this.uow.withTransaction(async (trx) => {
        const number = await this.assignNumber(poNumber, trx);
        const po = await this.poModel()
          .query(trx)
          .insert({
            ...header,
            poNumber: number,
            status: 'open',
            userId: this.cls.get('userId') ?? null,
          } as any);
        for (const l of lines) {
          await this.lineModel()
            .query(trx)
            .insert({ ...this.lineRow(l), purchaseOrderId: po.id } as any);
        }
        return po.id;
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw poError(PoError.PO_NUMBER_EXISTS);
      throw e;
    }
    return this.getOne(id);
  }

  public async edit(id: number, dto: PurchaseOrderDto) {
    const { header, lines, poNumber } = await this.prepare(dto);
    try {
      await this.uow.withTransaction(async (trx) => {
        const po = await this.poModel().query(trx).findById(id).forUpdate();
        if (!po) throw poError(PoError.PO_NOT_FOUND, { id });
        const existing = await this.lineModel()
          .query(trx)
          .where('purchase_order_id', id);
        const receipts = await this.receiptModel()
          .query(trx)
          .where('purchase_order_id', id);
        const withReceipts = new Set(
          receipts.map((r) => r.purchaseOrderLineId),
        );
        if (receipts.length && header.vendorId !== po.vendorId) {
          throw poError(PoError.PO_VENDOR_MISMATCH, { id });
        }
        validatePoEdit(
          existing.map(
            (l): ExistingPoLine => ({
              ...lineStateFromRow(l),
              id: l.id,
              accountId: l.accountId ?? null,
              itemId: l.itemId ?? null,
              hasReceipts: withReceipts.has(l.id),
            }),
          ),
          lines,
        );
        const number =
          poNumber && poNumber !== po.poNumber
            ? await this.assignNumber(poNumber, trx, id)
            : po.poNumber;
        await this.poModel()
          .query(trx)
          .patchAndFetchById(id, { ...header, poNumber: number } as any);
        const keep = new Set(lines.filter((l) => l.id).map((l) => l.id!));
        const removed = existing
          .filter((l) => !keep.has(l.id))
          .map((l) => l.id);
        if (removed.length) {
          await this.lineModel().query(trx).whereIn('id', removed).delete();
        }
        for (const l of lines) {
          if (l.id) {
            await this.lineModel()
              .query(trx)
              .patchAndFetchById(l.id, this.lineRow(l) as any);
          } else {
            await this.lineModel()
              .query(trx)
              .insert({ ...this.lineRow(l), purchaseOrderId: id } as any);
          }
        }
        await this.recompute([id], trx);
      });
    } catch (e) {
      if (isDuplicateKey(e)) throw poError(PoError.PO_NUMBER_EXISTS);
      throw e;
    }
    return this.getOne(id);
  }

  public async delete(id: number) {
    await this.uow.withTransaction(async (trx) => {
      const po = await this.poModel().query(trx).findById(id).forUpdate();
      if (!po) throw poError(PoError.PO_NOT_FOUND, { id });
      const receipt = await this.receiptModel()
        .query(trx)
        .where('purchase_order_id', id)
        .first();
      if (receipt) throw poError(PoError.PO_HAS_RECEIPTS, { id });
      await this.lineModel().query(trx).where('purchase_order_id', id).delete();
      await this.poModel().query(trx).deleteById(id);
    });
    return { id, deleted: true };
  }

  /** Manual close of the whole PO, or of some lines (`lineIds`). */
  public async setClosed(id: number, closed: boolean, lineIds?: number[]) {
    await this.uow.withTransaction(async (trx) => {
      const po = await this.poModel().query(trx).findById(id).forUpdate();
      if (!po) throw poError(PoError.PO_NOT_FOUND, { id });
      const lines = await this.lineModel()
        .query(trx)
        .where('purchase_order_id', id);
      const ids = Array.isArray(lineIds) ? lineIds.map(Number) : [];
      if (ids.length) {
        const own = new Set(lines.map((l) => l.id));
        const bad = ids.find((x) => !own.has(x));
        if (bad) throw poError(PoError.PO_LINE_NOT_FOUND, { id: bad });
        await this.lineModel()
          .query(trx)
          .whereIn('id', ids)
          .patch({ closed } as any);
      } else if (closed) {
        await this.poModel()
          .query(trx)
          .findById(id)
          .patch({ closedManuallyAt: new Date() } as any);
      } else {
        await this.poModel()
          .query(trx)
          .findById(id)
          .patch({ closedManuallyAt: null } as any);
        await this.lineModel()
          .query(trx)
          .where('purchase_order_id', id)
          .patch({ closed: false } as any);
      }
      await this.recompute([id], trx);
      await this.auditLog.record({
        trx,
        action: closed ? 'purchase_order_closed' : 'purchase_order_reopened',
        subject: 'PurchaseOrder',
        subjectId: id,
        metadata: { poNumber: po.poNumber, lineIds: ids },
      });
    });
    return this.getOne(id);
  }

  // ------------------------------------------------------------ receipts

  /** Ids of the receipts' bills that are open (posted); drafts are left out. */
  private async openBillIds(
    receipts: ObPurchaseOrderReceipt[],
    trx?: Knex.Transaction,
  ): Promise<Set<number>> {
    const billIds = [
      ...new Set(
        receipts
          .filter((r) => r.documentType === 'bill')
          .map((r) => Number(r.documentId)),
      ),
    ];
    if (!billIds.length) return new Set();
    const open = await this.billModel()
      .query(trx)
      .whereIn('id', billIds)
      .whereNotNull('opened_at')
      .select('id');
    return new Set(open.map((b: any) => Number(b.id)));
  }

  /** Locks POs in id order (the serialising lock for every receipt change). */
  public async lockPurchaseOrders(ids: number[], trx: Knex.Transaction) {
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    if (!sorted.length) return [];
    return this.poModel()
      .query(trx)
      .whereIn('id', sorted)
      .orderBy('id')
      .forUpdate();
  }

  /**
   * Recomputes each line's received quantity/amount from the receipts table and each PO's
   * status. Takes the PO locks first.
   */
  public async recompute(poIds: number[], trx: Knex.Transaction) {
    const pos = await this.lockPurchaseOrders(poIds, trx);
    if (!pos.length) return;
    const ids = pos.map((p) => p.id);
    const lines = await this.lineModel()
      .query(trx)
      .whereIn('purchase_order_id', ids);
    const receipts = await this.receiptModel()
      .query(trx)
      .whereIn('purchase_order_id', ids);
    // Only posted documents receive: a draft bill's receipts are links, not receipts.
    const openBills = await this.openBillIds(receipts, trx);
    const sums = sumReceipts(
      receipts.filter((r) => receiptCounts(r, openBills)),
    );
    for (const l of lines) {
      const s = sums.get(l.id) ?? { quantityMilli: 0, amountMilli: 0 };
      if (
        toMilli(l.receivedQuantity) !== s.quantityMilli ||
        toMilli(l.receivedAmount) !== s.amountMilli
      ) {
        await this.lineModel()
          .query(trx)
          .findById(l.id)
          .patch({
            receivedQuantity: fromMilli(s.quantityMilli),
            receivedAmount: fromMilli(s.amountMilli),
          } as any);
      }
      l.receivedQuantity = fromMilli(s.quantityMilli);
      l.receivedAmount = fromMilli(s.amountMilli);
    }
    for (const po of pos) {
      const status = poStatus(
        Boolean(po.closedManuallyAt),
        lines.filter((l) => l.purchaseOrderId === po.id).map(lineStateFromRow),
      );
      if (status !== po.status) {
        await this.poModel()
          .query(trx)
          .findById(po.id)
          .patch({ status } as any);
      }
    }
  }
}
