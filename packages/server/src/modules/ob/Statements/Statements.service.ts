import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { Customer } from '@/modules/Customers/models/Customer';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { ObStatement } from './models/ObStatement.model';
import {
  creditUsesAfter,
  openDocumentsAsOf,
  overdueDaysAsOf,
} from '../Aging/openDocumentsAsOf';
import {
  agingBuckets,
  buildActivity,
  buildOpenItems,
  fromMilli,
  matchesBalanceStatus,
  OpenCreditLike,
  OpenInvoiceLike,
  refundReceiptOwners,
  resolveStatementParams,
  StatementError,
  statementError,
  StatementParams,
  toMilli,
} from './Statements.utils';
import {
  CreateStatementsDto,
  StatementQueryDto,
  StatementRecipientsQueryDto,
} from './dtos/Statement.dto';

/**
 * Evenbooks B3: customer statements computed from the A/R ledger (the same rows the
 * Customer Balance Summary sums) plus the open invoices and credits behind A/R aging.
 */
@Injectable()
export class StatementsService {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly cls: ClsService,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(AccountTransaction.name)
    private readonly ledgerModel: TenantModelProxy<typeof AccountTransaction>,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,

    @Inject(ObStatement.name)
    private readonly statementModel: TenantModelProxy<typeof ObStatement>,

    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  /**
   * P4 D2: the customer's live refund receipts, so the statement shows each one as a single
   * "Refund receipt" line instead of its credit memo and refund. Voided ones are left to their
   * halves, whose reversals net each to zero and drop out.
   */
  private async refundReceiptOwners(customerId: number) {
    const rows = await this.tenantKnex()('ob_refund_receipts as r')
      .leftJoin('credit_notes as c', 'c.id', 'r.credit_note_id')
      .where('r.customer_id', customerId)
      .whereNull('r.voided_at')
      .select(
        'r.id',
        'r.credit_note_id as creditNoteId',
        'r.refund_credit_note_id as refundCreditNoteId',
        'c.credit_note_number as number',
      );
    return refundReceiptOwners(
      rows.map((r: any) => ({
        id: Number(r.id),
        creditNoteId: Number(r.creditNoteId),
        refundCreditNoteId: Number(r.refundCreditNoteId),
        number: r.number ?? null,
      })),
    );
  }

  private async receivableAccountIds(): Promise<number[]> {
    const accounts = await this.accountModel()
      .query()
      .where('accountType', ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE);
    return accounts.map((a) => a.id);
  }

  private async getCustomer(customerId: number) {
    const customer = await this.customerModel().query().findById(customerId);
    if (!customer) throw statementError(StatementError.CUSTOMER_NOT_FOUND);
    return customer;
  }

  /** Invoices open on `asOf`, with their balance on that date, in base currency. */
  private async openInvoices(
    customerIds: number[] | null,
    asOf: string,
  ): Promise<Array<OpenInvoiceLike & { customerId: number }>> {
    const invoices = await openDocumentsAsOf<SaleInvoice>(
      this.invoiceModel(),
      'invoice',
      asOf,
      (q) => {
        if (customerIds) q.whereIn('customer_id', customerIds);
        q.orderBy([
          { column: 'invoice_date', order: 'asc' },
          { column: 'id', order: 'asc' },
        ]);
      },
      customerIds,
    );
    return invoices.map((inv) => ({
      id: inv.id,
      customerId: inv.customerId,
      invoiceNo: inv.invoiceNo,
      invoiceDate: inv.invoiceDate,
      dueDate: inv.dueDate,
      totalLocal: inv.totalLocal,
      dueAmountLocal: inv.dueAmountLocal,
    }));
  }

  /**
   * A5 unapplied payments and open credit memos dated on or before `asOf`. Credit used after that
   * date (applied to a later invoice, or refunded later) was still open on it.
   */
  private async openCredits(
    customerId: number,
    asOf: string,
  ): Promise<OpenCreditLike[]> {
    const payments = await this.paymentModel()
      .query()
      .where('customer_id', customerId)
      .where('payment_date', '<=', asOf)
      .withGraphFetched('entries');
    const paymentUses = await creditUsesAfter(
      this.tenantKnex(),
      'payment',
      payments.map((p) => p.id),
      asOf,
    );
    const credits: OpenCreditLike[] = [];
    for (const p of payments) {
      const applied = (p.entries || []).reduce(
        (a, e) => a + toMilli(e.paymentAmount),
        0,
      );
      const unapplied =
        toMilli(p.amount) - applied + Number(paymentUses.get(p.id) ?? 0);
      if (unapplied > 0) {
        const rate = Number(p.exchangeRate) || 1;
        credits.push({
          id: p.id,
          kind: 'payment',
          number: p.paymentReceiveNo,
          date: p.paymentDate,
          originalLocal: fromMilli(Math.round(toMilli(p.amount) * rate)),
          openLocal: fromMilli(Math.round(unapplied * rate)),
        });
      }
    }
    const notes = await this.creditNoteModel()
      .query()
      .where('customer_id', customerId)
      .whereNotNull('opened_at')
      .where('credit_note_date', '<=', asOf);
    const noteUses = await creditUsesAfter(
      this.tenantKnex(),
      'credit_note',
      notes.map((n) => n.id),
      asOf,
    );
    for (const n of notes) {
      const remaining =
        toMilli(n.creditsRemaining) + Number(noteUses.get(n.id) ?? 0);
      if (remaining > 0) {
        const rate = Number(n.exchangeRate) || 1;
        credits.push({
          id: n.id,
          kind: 'credit_note',
          number: n.creditNoteNumber,
          date: n.creditNoteDate,
          // Evenbooks P4a (D9): the posted total (after discount, adjustment and tax).
          originalLocal: fromMilli(Math.round(toMilli(n.total) * rate)),
          openLocal: fromMilli(Math.round(remaining * rate)),
        });
      }
    }
    return credits;
  }

  private async ledgerRows(customerId: number, endDate: string) {
    const arIds = await this.receivableAccountIds();
    if (!arIds.length) return [];
    return this.ledgerModel()
      .query()
      .whereIn('accountId', arIds)
      .where('contactId', customerId)
      .modify('filterByBasis', AccountingBasis.Accrual)
      .where('date', '<=', endDate)
      .orderBy([
        { column: 'date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
  }

  /** A/R ledger balance per customer as of `asOf` (general + accrual rows). */
  private async balancesByCustomer(asOf: string) {
    const arIds = await this.receivableAccountIds();
    const map = new Map<number, number>();
    if (!arIds.length) return map;
    const rows: any[] = await this.ledgerModel()
      .query()
      .whereIn('accountId', arIds)
      .modify('filterByBasis', AccountingBasis.Accrual)
      .where('date', '<=', asOf)
      .whereNotNull('contactId')
      .groupBy('contactId')
      .select('contactId')
      .sum('debit as debit')
      .sum('credit as credit');
    for (const r of rows) {
      map.set(Number(r.contactId), toMilli(r.debit) - toMilli(r.credit));
    }
    return map;
  }

  /** Computes a statement for one customer. */
  public async compute(customerId: number, params: StatementParams) {
    const customer = await this.getCustomer(customerId);
    const meta = await this.tenancyContext.getTenantMetadata();
    const asOf = params.endDate;
    const rows = await this.ledgerRows(customerId, asOf);
    const activity = buildActivity(
      rows as any,
      params.startDate || '0000-01-01',
      await this.refundReceiptOwners(customerId),
    );
    const invoices = await this.openInvoices([customerId], asOf);
    const credits = await this.openCredits(customerId, asOf);
    const openItems = buildOpenItems(invoices, credits);
    const aging = agingBuckets(invoices, credits, asOf);
    const ledgerBalance = activity.endingBalance;
    const isOpenItem = params.statementType === 'open_item';
    const endingBalance = isOpenItem ? openItems.total : ledgerBalance;
    return {
      customer: {
        id: customer.id,
        displayName: customer.displayName,
        email: customer.email ?? null,
        currencyCode: customer.currencyCode,
      },
      statementType: params.statementType,
      statementDate: params.statementDate,
      startDate: params.startDate,
      endDate: params.endDate,
      currencyCode: meta.baseCurrency,
      openingBalance: isOpenItem ? null : activity.openingBalance,
      lines: isOpenItem ? [] : activity.lines,
      openItems: openItems.lines,
      totalCharges: isOpenItem ? null : activity.totalCharges,
      totalCredits: isOpenItem ? null : activity.totalCredits,
      endingBalance,
      aging,
      reconciliation: {
        ledgerBalance,
        openItemTotal: openItems.total,
        difference: fromMilli(
          toMilli(openItems.total) - toMilli(ledgerBalance),
        ),
      },
    };
  }

  public async preview(customerId: number, query: StatementQueryDto) {
    return this.compute(customerId, resolveStatementParams(query));
  }

  /** The Statement form grid: customers matching the balance-status filter. */
  public async recipients(query: StatementRecipientsQueryDto) {
    const params = resolveStatementParams(query);
    const balances = await this.balancesByCustomer(params.endDate);
    const open = await this.openInvoices(null, params.endDate);
    const overdue = new Set(
      open
        .filter((inv) => overdueDaysAsOf(inv.dueDate, params.endDate) > 0)
        .map((inv) => Number(inv.customerId)),
    );
    const customers = await this.customerModel()
      .query()
      .onBuild((q) => {
        if (query.customerIds?.length) q.whereIn('id', query.customerIds);
      })
      .orderBy('display_name');
    return {
      ...params,
      customerBalanceStatus: query.customerBalanceStatus || 'all',
      recipients: customers
        .map((c) => ({
          customerId: c.id,
          displayName: c.displayName,
          email: c.email ?? null,
          balance: fromMilli(balances.get(c.id) || 0),
          overdue: overdue.has(c.id),
        }))
        .filter((r) =>
          matchesBalanceStatus(
            query.customerBalanceStatus,
            r.balance,
            r.overdue,
          ),
        ),
    };
  }

  /** Saves one non-posting statement record per matching customer. */
  public async createStatements(dto: CreateStatementsDto) {
    const { recipients, ...params } = await this.recipients(dto);
    if (!recipients.length) {
      throw statementError(StatementError.STATEMENT_NO_CUSTOMERS);
    }
    const p = resolveStatementParams(params);
    const meta = await this.tenancyContext.getTenantMetadata();
    const out = [];
    for (const r of recipients.slice(0, 500)) {
      const st = await this.compute(r.customerId, p);
      const rec = await this.statementModel()
        .query()
        .insert({
          customerId: r.customerId,
          statementType: p.statementType,
          statementDate: p.statementDate,
          startDate: p.startDate,
          endDate: p.endDate,
          endingBalance: st.endingBalance,
          currencyCode: meta.baseCurrency,
          userId: this.cls.get('userId') ?? null,
        } as any);
      out.push(this.serializeRecord(rec, r.displayName));
    }
    return { statements: out };
  }

  private serializeRecord(rec: ObStatement, displayName?: string) {
    const d = (v: any) => (v ? moment(v).format('YYYY-MM-DD') : null);
    return {
      id: rec.id,
      customerId: rec.customerId,
      customerName: displayName ?? null,
      statementType: rec.statementType,
      statementDate: d(rec.statementDate),
      startDate: d(rec.startDate),
      endDate: d(rec.endDate),
      endingBalance: Number(rec.endingBalance),
      currencyCode: rec.currencyCode,
      createdAt: rec.createdAt ?? null,
    };
  }

  public async list(customerId?: number) {
    const recs = await this.statementModel()
      .query()
      .onBuild((q) => {
        if (customerId) q.where('customer_id', customerId);
      })
      .orderBy('id', 'desc')
      .limit(500);
    return { statements: recs.map((r) => this.serializeRecord(r)) };
  }

  private async getRecord(id: number) {
    const rec = await this.statementModel().query().findById(id);
    if (!rec) throw statementError(StatementError.STATEMENT_NOT_FOUND);
    return rec;
  }

  public recordParams(rec: ObStatement): StatementParams {
    const d = (v: any) => (v ? moment(v).format('YYYY-MM-DD') : undefined);
    return resolveStatementParams({
      statementType: rec.statementType,
      statementDate: d(rec.statementDate),
      startDate: d(rec.startDate),
      endDate: d(rec.endDate),
    });
  }

  /** A saved statement, recomputed live from its parameters. */
  public async getOne(id: number) {
    const rec = await this.getRecord(id);
    const st = await this.compute(rec.customerId, this.recordParams(rec));
    return { ...this.serializeRecord(rec), statement: st };
  }

  public async getRecordStatement(id: number) {
    const rec = await this.getRecord(id);
    return this.compute(rec.customerId, this.recordParams(rec));
  }
}
