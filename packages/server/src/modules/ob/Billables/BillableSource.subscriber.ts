import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Customer } from '@/modules/Customers/models/Customer';
import { Item } from '@/modules/Items/models/Item';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '@/modules/ob/Void/Void.events';
import {
  BillableChargesService,
  SourceLineFull,
  billLineFromRow,
  expenseLineFromRow,
} from './BillableCharges.service';
import { BillableSettingsService } from './BillableSettings.service';
import {
  BillableError,
  billableError,
  billedLineViolation,
  validateBillableLines,
} from './Billables.utils';

/**
 * Evenbooks M7-3b: billable lines on expenses (and checks) and bills. Validates the lines,
 * locks billed lines, and keeps the unbilled charges in step with the posted source.
 */
@Injectable()
export class BillableSourceSubscriber {
  constructor(
    private readonly charges: BillableChargesService,
    private readonly settings: BillableSettingsService,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
  ) {}

  private async validate(
    lines: Array<SourceLineFull & { itemId?: number | null }>,
    trx: Knex.Transaction,
    previouslyBillable: Set<number> = new Set(),
  ) {
    const billable = lines.filter((l) => l.billable);
    if (!billable.length) return;
    const { enabled } = await this.settings.getSettings(trx);
    const customerIds = [
      ...new Set(
        billable.map((l) => Number(l.billableCustomerId)).filter(Boolean),
      ),
    ];
    const customers = customerIds.length
      ? await this.customerModel().query(trx).whereIn('id', customerIds)
      : [];
    const itemIds = [
      ...new Set(billable.map((l) => Number(l.itemId)).filter(Boolean)),
    ];
    const items = itemIds.length
      ? await this.itemModel().query(trx).whereIn('id', itemIds)
      : [];
    validateBillableLines(billable, {
      enabled,
      customers: new Map(
        customers.map((c: any) => [
          c.id,
          { active: Boolean(c.active), contactService: c.contactService },
        ]),
      ),
      inventoryItemIds: new Set(
        items.filter((i: any) => i.type === 'inventory').map((i) => i.id),
      ),
      previouslyBillable,
    });
  }

  /** Edit: billed lines must be unchanged; new billable lines are validated. */
  private async validateEdit(
    type: 'expense' | 'bill',
    id: number,
    next: Array<SourceLineFull & { itemId?: number | null }>,
    trx: Knex.Transaction,
  ) {
    let billed;
    try {
      billed = await this.charges.chargesForSource(type, id, trx, 'billed');
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
    const src = await this.charges.loadSource(type, id, trx);
    const old = src?.lines || [];
    if (type === 'bill') {
      // The engine fills a missing cost account from the item; keep the stored one then.
      next.forEach((l, i) => {
        const o = old.find((x) => x.index === l.index);
        const raw = (l as any).__raw;
        if (o && raw && !raw.costAccountId) {
          const sameItem =
            o.accountKey.split('|')[0] === l.accountKey.split('|')[0];
          if (sameItem) next[i] = { ...l, accountKey: o.accountKey };
        }
      });
    }
    const idx = billedLineViolation(billed, next, old);
    if (idx !== null) {
      throw billableError(BillableError.BILLABLE_LINE_BILLED, { index: idx });
    }
    await this.validate(
      next,
      trx,
      new Set(old.filter((l) => l.billable).map((l) => l.index)),
    );
  }

  private async rebuild(
    type: 'expense' | 'bill',
    id: number,
    trx?: Knex.Transaction,
  ) {
    if (!trx) return;
    try {
      await this.charges.rebuildForSource(type, id, trx);
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
  }

  private expenseLines(dto: any) {
    return ((dto?.categories || []) as any[]).map((c, i) =>
      expenseLineFromRow(c, i),
    );
  }

  private billLines(dto: any) {
    return ((dto?.entries || []) as any[]).map((e, i) => ({
      ...billLineFromRow(e, i),
      itemId: e.itemId ? Number(e.itemId) : null,
      __raw: e,
    }));
  }

  // ---- Expenses (and checks) ----

  @OnEvent(events.expenses.onCreating, { suppressErrors: false })
  async onExpenseCreating({ expenseDTO, trx }: any) {
    await this.validate(this.expenseLines(expenseDTO), trx);
  }

  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  async onExpenseEditing({ oldExpense, expenseDTO, trx }: any) {
    await this.validateEdit(
      'expense',
      oldExpense.id,
      this.expenseLines(expenseDTO),
      trx,
    );
  }

  @OnEvent(events.expenses.onCreated, { suppressErrors: false })
  async onExpenseCreated({ expenseId, trx }: any) {
    await this.rebuild('expense', expenseId, trx);
  }

  @OnEvent(events.expenses.onEdited, { suppressErrors: false })
  async onExpenseEdited({ expenseId, trx }: any) {
    await this.rebuild('expense', expenseId, trx);
  }

  @OnEvent(events.expenses.onPublished, { suppressErrors: false })
  async onExpensePublished({ expenseId, trx }: any) {
    await this.rebuild('expense', expenseId, trx);
  }

  @OnEvent(events.expenses.onDeleting, { suppressErrors: false })
  async onExpenseDeleting({ oldExpense, trx }: any) {
    await this.remove('expense', oldExpense.id, trx);
  }

  // ---- Bills ----

  @OnEvent(events.bill.onCreating, { suppressErrors: false })
  async onBillCreating({ billDTO, trx }: any) {
    await this.validate(this.billLines(billDTO), trx);
  }

  @OnEvent(events.bill.onEditing, { suppressErrors: false })
  async onBillEditing({ oldBill, billDTO, trx }: any) {
    await this.validateEdit('bill', oldBill.id, this.billLines(billDTO), trx);
  }

  @OnEvent(events.bill.onCreated, { suppressErrors: false })
  async onBillCreated({ bill, trx }: any) {
    await this.rebuild('bill', bill.id, trx);
  }

  @OnEvent(events.bill.onEdited, { suppressErrors: false })
  async onBillEdited({ bill, trx }: any) {
    await this.rebuild('bill', bill.id, trx);
  }

  @OnEvent(events.bill.onOpened, { suppressErrors: false })
  async onBillOpened({ bill, trx }: any) {
    await this.rebuild('bill', bill.id, trx);
  }

  @OnEvent(events.bill.onDeleting, { suppressErrors: false })
  async onBillDeleting({ oldBill, trx }: any) {
    await this.remove('bill', oldBill.id, trx);
  }

  private async remove(type: 'expense' | 'bill', id: number, trx: any) {
    try {
      await this.charges.removeForSource(type, id, trx);
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
  }

  /** A source voided while unbilled: its charges never posted, so they go. */
  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onVoided({ descriptor, documentId, trx }: ObDocumentVoidedPayload) {
    const type =
      descriptor?.type === 'Expense'
        ? 'expense'
        : descriptor?.type === 'Bill'
          ? 'bill'
          : null;
    if (!type) return;
    await this.remove(type, documentId, trx);
  }
}
