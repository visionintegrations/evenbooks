import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { Expense } from '@/modules/Expenses/models/Expense.model';
import { ExpenseCategory } from '@/modules/Expenses/models/ExpenseCategory.model';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ObBillableCharge } from './models/ObBillableCharge.model';
import {
  OB_BILLABLE_CHARGES_RELEASED,
  ObBillableChargesReleasedPayload,
} from './Billables.events';
import {
  BillableError,
  BillableSourceType,
  ComparableLine,
  DesiredCharge,
  SourceLine,
  billEntryCostMilli,
  billableError,
  desiredCharges,
  fromMilli,
  planRebuild,
  toMilli,
} from './Billables.utils';

export type SourceLineFull = SourceLine & ComparableLine;

export interface SourceHeader {
  type: 'expense' | 'bill';
  id: number;
  posted: boolean;
  currencyCode: string;
  date: string | Date | null;
  number: string | null;
}

export const expenseLineFromRow = (c: any, i = 0): SourceLineFull => ({
  index: Number(c.index ?? i + 1),
  billable: Boolean(c.billable),
  billableCustomerId: c.billableCustomerId
    ? Number(c.billableCustomerId)
    : null,
  description: c.description ?? null,
  costMilli: toMilli(c.amount),
  projectId: c.projectId ?? null,
  accountKey: `a:${Number(c.expenseAccountId) || 0}`,
});

export const billLineFromRow = (e: any, i = 0): SourceLineFull => ({
  index: Number(e.index ?? i + 1),
  billable: Boolean(e.billable),
  billableCustomerId: e.billableCustomerId
    ? Number(e.billableCustomerId)
    : null,
  description: e.description ?? null,
  costMilli: billEntryCostMilli(e),
  projectId: e.projectId ?? null,
  accountKey: `i:${Number(e.itemId) || 0}|a:${Number(e.costAccountId) || 0}`,
});

/**
 * Hides what only the source document's viewers may see (its number, date and cost).
 * The description and the billable amount stay, so invoice users can still bill it.
 */
export const redactSource = <T extends Record<string, any>>(c: T): T => ({
  ...c,
  sourceId: null,
  sourceLineIndex: null,
  sourceDate: null,
  sourceNumber: null,
  costAmount: null,
  markupAmount: null,
  markupPercent: null,
});

/** Evenbooks M7-3b: charge rows for expense/bill sources, and the drawer queries. */
@Injectable()
export class BillableChargesService {
  constructor(
    @Inject(ObBillableCharge.name)
    private readonly chargeModel: TenantModelProxy<typeof ObBillableCharge>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(Expense.name)
    private readonly expenseModel: TenantModelProxy<typeof Expense>,
    @Inject(ExpenseCategory.name)
    private readonly categoryModel: TenantModelProxy<typeof ExpenseCategory>,
    @Inject(ItemEntry.name)
    private readonly entryModel: TenantModelProxy<typeof ItemEntry>,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  public charges() {
    return this.chargeModel();
  }

  /** The source's header and its current lines, read inside `trx`. */
  public async loadSource(
    type: 'expense' | 'bill',
    id: number,
    trx?: Knex.Transaction,
  ): Promise<{ header: SourceHeader; lines: SourceLineFull[] } | null> {
    if (type === 'expense') {
      const exp = await this.expenseModel().query(trx).findById(id);
      if (!exp) return null;
      const rows = await this.categoryModel()
        .query(trx)
        .where('expense_id', id)
        .orderBy('index');
      return {
        header: {
          type,
          id,
          posted: Boolean(exp.publishedAt),
          currencyCode: exp.currencyCode,
          date: (exp as any).paymentDate ?? null,
          number: (exp as any).referenceNo ?? null,
        },
        lines: rows.map((r, i) => expenseLineFromRow(r, i)),
      };
    }
    const bill = await this.billModel().query(trx).findById(id);
    if (!bill) return null;
    const rows = await this.entryModel()
      .query(trx)
      .where('reference_type', 'Bill')
      .where('reference_id', id)
      .orderBy('index');
    return {
      header: {
        type,
        id,
        posted: Boolean((bill as any).openedAt),
        currencyCode: bill.currencyCode,
        date: (bill as any).billDate ?? null,
        number: (bill as any).billNumber ?? null,
      },
      lines: rows.map((r, i) => billLineFromRow(r, i)),
    };
  }

  public async chargesForSource(
    type: BillableSourceType,
    id: number,
    trx: Knex.Transaction,
    status?: 'billed' | 'unbilled',
  ) {
    const q = this.chargeModel()
      .query(trx)
      .where('source_type', type)
      .where('source_id', id)
      .orderBy('id')
      .forUpdate();
    if (status) q.where('status', status);
    return q;
  }

  /** Billed rows stay; unbilled rows follow the source's current lines. */
  public async rebuildForSource(
    type: 'expense' | 'bill',
    id: number,
    trx: Knex.Transaction,
  ) {
    const src = await this.loadSource(type, id, trx);
    if (!src) return;
    const existing = await this.chargesForSource(type, id, trx);
    await this.applyPlan(
      planRebuild(existing as any, desiredCharges(src.header, src.lines)),
      trx,
    );
  }

  /**
   * M7-3d-c: makes the unbilled charges of each given source match `desired` (one entry
   * per source id; null = no charge). Billed rows are never touched. Locks the rows first.
   */
  public async syncCharges(
    type: BillableSourceType,
    desired: Map<number, DesiredCharge | null>,
    trx: Knex.Transaction,
    existingRows?: ObBillableCharge[],
  ) {
    const ids = [...desired.keys()];
    if (!ids.length) return;
    const existing =
      existingRows ??
      (await this.chargeModel()
        .query(trx)
        .where('source_type', type)
        .whereIn('source_id', ids)
        .orderBy('id')
        .forUpdate());
    for (const id of ids) {
      const want = desired.get(id);
      await this.applyPlan(
        planRebuild(
          existing.filter((c) => Number(c.sourceId) === id) as any,
          want ? [want] : [],
        ),
        trx,
      );
    }
  }

  private async applyPlan(
    plan: ReturnType<typeof planRebuild>,
    trx: Knex.Transaction,
  ) {
    if (plan.deleteIds.length) {
      await this.chargeModel()
        .query(trx)
        .whereIn('id', plan.deleteIds)
        .delete();
    }
    for (const u of plan.updates) {
      await this.chargeModel()
        .query(trx)
        .findById(u.id)
        .patch({ ...u.patch, updatedAt: new Date() } as any);
    }
    for (const row of plan.inserts) {
      await this.chargeModel()
        .query(trx)
        .insert({ ...row, status: 'unbilled', markupAmount: 0 } as any);
    }
  }

  /** Deletes the source's charges (none may be billed). */
  public async removeForSource(
    type: 'expense' | 'bill',
    id: number,
    trx: Knex.Transaction,
  ) {
    const rows = await this.chargesForSource(type, id, trx);
    if (rows.some((r) => r.status === 'billed')) {
      throw billableError(BillableError.BILLABLE_LINE_BILLED, {
        index: rows.find((r) => r.status === 'billed')!.sourceLineIndex,
      });
    }
    if (rows.length) {
      await this.chargeModel()
        .query(trx)
        .whereIn(
          'id',
          rows.map((r) => r.id),
        )
        .delete();
    }
  }

  /** Adds `deltaMilli` to the source document's `invoiced_amount`. */
  public async adjustInvoiced(
    type: string,
    id: number,
    deltaMilli: number,
    trx: Knex.Transaction,
  ) {
    if (!deltaMilli) return;
    const model =
      type === 'expense'
        ? this.expenseModel()
        : type === 'bill'
          ? this.billModel()
          : null;
    if (!model) return;
    await (model as any)
      .query(trx)
      .where('id', id)
      .increment('invoiced_amount', fromMilli(deltaMilli));
  }

  /**
   * Returns the invoice's charges to unbilled and takes their cost off the sources, then
   * announces the released charges (M7-3d-c: trip charges are re-priced at the current rate).
   */
  public async releaseCharges(
    charges: ObBillableCharge[],
    trx: Knex.Transaction,
  ) {
    const released: ObBillableCharge[] = [];
    for (const c of charges) {
      if (c.status !== 'billed') continue;
      released.push(c);
      await this.chargeModel()
        .query(trx)
        .findById(c.id)
        .patch({
          status: 'unbilled',
          invoiceId: null,
          invoiceLineIndex: null,
          invoiceMarkupLineIndex: null,
          markupPercent: null,
          markupAmount: 0,
          billedAt: null,
          updatedAt: new Date(),
        } as any);
      await this.adjustInvoiced(
        c.sourceType,
        c.sourceId,
        -toMilli(c.costAmount),
        trx,
      );
    }
    if (released.length) {
      await this.eventEmitter.emitAsync(OB_BILLABLE_CHARGES_RELEASED, {
        charges: released,
        trx,
      } as ObBillableChargesReleasedPayload);
    }
  }

  private async withSourceInfo(
    rows: ObBillableCharge[],
    canViewSource: (sourceType: string) => boolean = () => true,
  ) {
    const ids = (t: string) => [
      ...new Set(rows.filter((r) => r.sourceType === t).map((r) => r.sourceId)),
    ];
    const exp = ids('expense').length
      ? await this.expenseModel().query().whereIn('id', ids('expense'))
      : [];
    const bills = ids('bill').length
      ? await this.billModel().query().whereIn('id', ids('bill'))
      : [];
    const trips = ids('trip').length
      ? await this.tenantKnex()('obTrips')
          .whereIn('id', ids('trip'))
          .select('id', 'tripDate')
      : [];
    const info = new Map<string, { date: any; number: string | null }>();
    trips.forEach((t: any) =>
      info.set(`trip:${t.id}`, { date: t.tripDate, number: null }),
    );
    exp.forEach((e: any) =>
      info.set(`expense:${e.id}`, {
        date: e.paymentDate,
        number: e.referenceNo ?? null,
      }),
    );
    bills.forEach((b: any) =>
      info.set(`bill:${b.id}`, {
        date: b.billDate,
        number: b.billNumber ?? null,
      }),
    );
    return rows.map((r) => {
      const out = this.serialize(r, info.get(`${r.sourceType}:${r.sourceId}`));
      return canViewSource(r.sourceType) ? out : redactSource(out);
    });
  }

  public serialize(
    r: ObBillableCharge,
    src?: { date: any; number: string | null },
  ) {
    const cost = Number(r.costAmount);
    const markup = Number(r.markupAmount || 0);
    return {
      id: r.id,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      sourceLineIndex: r.sourceLineIndex,
      sourceDate: src?.date ?? null,
      sourceNumber: src?.number ?? null,
      projectId: r.projectId ?? null,
      customerId: r.customerId,
      description: r.description ?? null,
      costAmount: cost,
      currencyCode: r.currencyCode,
      status: r.status,
      markupPercent: r.markupPercent == null ? null : Number(r.markupPercent),
      markupAmount: markup,
      amount: fromMilli(toMilli(cost) + toMilli(markup)),
      invoiceId: r.invoiceId ?? null,
      invoiceLineIndex: r.invoiceLineIndex ?? null,
      invoiceMarkupLineIndex: r.invoiceMarkupLineIndex ?? null,
      billedAt: r.billedAt ?? null,
    };
  }

  public async getList(
    query: { customerId?: number; status?: string; invoiceId?: number },
    canViewSource?: (sourceType: string) => boolean,
  ) {
    const q = this.chargeModel().query().orderBy('id');
    if (query.customerId) q.where('customer_id', query.customerId);
    if (query.status) q.where('status', query.status);
    if (query.invoiceId) q.where('invoice_id', query.invoiceId);
    const rows = await q.limit(1000);
    return { data: await this.withSourceInfo(rows, canViewSource) };
  }

  public async getOne(
    id: number,
    canViewSource?: (sourceType: string) => boolean,
  ) {
    const row = await this.chargeModel().query().findById(id);
    if (!row) throw billableError(BillableError.BILLABLE_CHARGE_NOT_FOUND);
    return (await this.withSourceInfo([row], canViewSource))[0];
  }
}
