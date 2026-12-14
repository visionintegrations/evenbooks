import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { chunk } from 'lodash';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { isMissingTable } from '../BooksClosing/ClosingDate.service';
import { milliTimesRate, milliToCents, toMilli } from '../Reports/money';
import { BoxCode, isBoxCode } from './Vendor1099.constants';
import {
  AccountInfo1099,
  BillPaymentSource,
  BillShare,
  ExpenseSource,
  ReportInput,
  VendorCreditSource,
  VendorInfo,
} from './vendor1099.report';

const ID_CHUNK = 500;

const dateText = (value: unknown): string =>
  value instanceof Date
    ? moment(value).format('YYYY-MM-DD')
    : String(value ?? '').slice(0, 10);

/** Base-currency cents of amount x rate (rate 0/null counts as 1). */
const baseCents = (amount: unknown, rate: unknown): bigint =>
  milliToCents(milliTimesRate(amount, rate));

/**
 * Evenbooks M7-3a: loads the documents the 1099 report needs for one calendar
 * year. Raw tenant knex with camelCase identifiers (the snake-case mappers turn
 * them into the live UPPER_SNAKE names). Read-only.
 */
@Injectable()
export class Vendor1099Reader {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
  ) {}

  public async trackedVendors(): Promise<Map<number, VendorInfo>> {
    const rows = await this.tenantKnex()('obVendorTaxProfiles as p')
      .join('contacts as c', 'c.id', 'p.vendorId')
      .where('p.trackPayments', true)
      .where('c.contactService', 'vendor')
      .select('c.id', 'c.displayName', 'p.taxIdType', 'p.taxIdLast4');
    return new Map(
      rows.map((r: any) => [
        Number(r.id),
        {
          id: Number(r.id),
          name: String(r.displayName ?? ''),
          taxIdType: r.taxIdType ?? null,
          taxIdLast4: r.taxIdLast4 ?? null,
        },
      ]),
    );
  }

  public async accountBoxes(): Promise<Map<number, BoxCode>> {
    const rows = await this.tenantKnex()('obTaxFormAccountBoxes').select(
      'accountId',
      'box',
    );
    const map = new Map<number, BoxCode>();
    for (const r of rows as any[]) {
      if (isBoxCode(r.box)) map.set(Number(r.accountId), r.box);
    }
    return map;
  }

  public async accounts(): Promise<Map<number, AccountInfo1099>> {
    const rows = await this.tenantKnex()('accounts').select(
      'id',
      'name',
      'accountType',
    );
    return new Map(
      rows.map((r: any) => [
        Number(r.id),
        { name: String(r.name ?? ''), type: String(r.accountType ?? '') },
      ]),
    );
  }

  /** Voided ids by A1 document type (empty on tenants without the A1 table). */
  private async voids(): Promise<Map<string, Set<number>>> {
    const map = new Map<string, Set<number>>();
    try {
      const rows = await this.tenantKnex()('obDocumentVoids')
        .whereIn('documentType', [
          'Expense',
          'BillPayment',
          'Bill',
          'VendorCredit',
        ])
        .select('documentType', 'documentId');
      for (const r of rows as any[]) {
        if (!map.has(r.documentType)) map.set(r.documentType, new Set());
        map.get(r.documentType)!.add(Number(r.documentId));
      }
    } catch (e) {
      if (!isMissingTable(e)) throw e;
    }
    return map;
  }

  private async whereInChunks<T>(
    ids: number[],
    load: (part: number[]) => Promise<T[]>,
  ): Promise<T[]> {
    const out: T[] = [];
    for (const part of chunk(ids, ID_CHUNK)) out.push(...(await load(part)));
    return out;
  }

  /** Line weights of each bill, in document-currency thousandths. */
  private async billShares(
    billIds: number[],
    voided: Set<number>,
  ): Promise<Map<number, Omit<BillShare, 'amountCents'>>> {
    const bills = await this.whereInChunks(
      billIds,
      (part) =>
        this.billModel()
          .query()
          .whereIn('id', part)
          .withGraphFetched('entries.item') as unknown as Promise<Bill[]>,
    );
    const map = new Map<number, Omit<BillShare, 'amountCents'>>();
    for (const bill of bills) {
      const lines = (bill.entries ?? []).map((entry: any) => {
        const isInventory = entry.item?.type === 'inventory';
        const accountId = isInventory
          ? entry.item?.inventoryAccountId
          : (entry.costAccountId ?? entry.item?.costAccountId);
        return {
          index: Number(entry.index),
          accountId: accountId ? Number(accountId) : null,
          weight: toMilli(entry.totalExcludingTax),
        };
      });
      const linesTotal = lines.reduce((s, l) => s + l.weight, 0n);
      // Tax and adjustments take their share of each payment; a bill-level
      // discount lowers every line in proportion, so it adds no weight.
      const other = toMilli(bill.total) - linesTotal;
      map.set(bill.id, {
        billId: bill.id,
        billNumber: bill.billNumber ?? null,
        billVoided: voided.has(bill.id),
        lines,
        otherWeight: other > 0n ? other : 0n,
      });
    }
    return map;
  }

  public async load(year: number): Promise<ReportInput> {
    const [vendors, accountBoxes, accounts, voids] = await Promise.all([
      this.trackedVendors(),
      this.accountBoxes(),
      this.accounts(),
      this.voids(),
    ]);
    const input: ReportInput = {
      year,
      vendors,
      accountBoxes,
      accounts,
      expenses: [],
      billPayments: [],
      vendorCredits: [],
    };
    const vendorIds = [...vendors.keys()];
    if (!vendorIds.length || !accountBoxes.size) return input;

    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const knex = this.tenantKnex();
    const voidSet = (type: string) => voids.get(type) ?? new Set<number>();

    // Expenses and checks.
    const expenses = await this.whereInChunks(vendorIds, (part) =>
      knex('expensesTransactions')
        .whereIn('payeeId', part)
        .whereBetween('paymentDate', [from, to])
        .select(
          'id',
          'referenceNo',
          'paymentDate',
          'payeeId',
          'paymentAccountId',
          'publishedAt',
          'exchangeRate',
        ),
    );
    const categories = await this.whereInChunks(
      expenses.map((e: any) => Number(e.id)),
      (part) =>
        knex('expenseTransactionCategories')
          .whereIn('expenseId', part)
          .select('expenseId', 'index', 'expenseAccountId', 'amount'),
    );
    const linesByExpense = new Map<number, any[]>();
    for (const c of categories as any[]) {
      const id = Number(c.expenseId);
      if (!linesByExpense.has(id)) linesByExpense.set(id, []);
      linesByExpense.get(id)!.push(c);
    }
    input.expenses = expenses.map(
      (e: any): ExpenseSource => ({
        id: Number(e.id),
        number: e.referenceNo ?? null,
        date: dateText(e.paymentDate),
        vendorId: Number(e.payeeId),
        paymentAccountId: Number(e.paymentAccountId),
        published: !!e.publishedAt,
        voided: voidSet('Expense').has(Number(e.id)),
        lines: (linesByExpense.get(Number(e.id)) ?? [])
          .sort((a, b) => Number(a.index) - Number(b.index))
          .map((c) => ({
            index: Number(c.index),
            accountId: Number(c.expenseAccountId),
            amountCents: baseCents(c.amount, e.exchangeRate),
          })),
      }),
    );

    // Bill payments.
    const payments = await this.whereInChunks(vendorIds, (part) =>
      knex('billsPayments')
        .whereIn('vendorId', part)
        .whereBetween('paymentDate', [from, to])
        .select(
          'id',
          'paymentNumber',
          'paymentDate',
          'vendorId',
          'paymentAccountId',
          'exchangeRate',
        ),
    );
    const entries = await this.whereInChunks(
      payments.map((p: any) => Number(p.id)),
      (part) =>
        knex('billsPaymentsEntries')
          .whereIn('billPaymentId', part)
          .select('billPaymentId', 'billId', 'paymentAmount', 'index'),
    );

    // Vendor credits applied to bills (listed as excluded: not cash).
    const credits = await this.whereInChunks(vendorIds, (part) =>
      knex('vendorCredits')
        .whereIn('vendorId', part)
        .whereBetween('vendorCreditDate', [from, to])
        .select(
          'id',
          'vendorCreditNumber',
          'vendorCreditDate',
          'vendorId',
          'exchangeRate',
        ),
    );
    const applications = await this.whereInChunks(
      credits.map((c: any) => Number(c.id)),
      (part) =>
        knex('vendorCreditAppliedBill')
          .whereIn('vendorCreditId', part)
          .select('vendorCreditId', 'billId', 'amount'),
    );

    const billIds = [
      ...new Set(
        [...entries, ...applications].map((e: any) => Number(e.billId)),
      ),
    ];
    const shares = await this.billShares(billIds, voidSet('Bill'));
    const share = (billId: number, amountCents: bigint): BillShare =>
      shares.has(billId)
        ? { ...shares.get(billId)!, amountCents }
        : {
            billId,
            billNumber: null,
            billVoided: false,
            amountCents,
            lines: [],
            otherWeight: 1n,
          };

    input.billPayments = payments.map(
      (p: any): BillPaymentSource => ({
        id: Number(p.id),
        number: p.paymentNumber ?? null,
        date: dateText(p.paymentDate),
        vendorId: Number(p.vendorId),
        paymentAccountId: Number(p.paymentAccountId),
        voided: voidSet('BillPayment').has(Number(p.id)),
        entries: (entries as any[])
          .filter((e) => Number(e.billPaymentId) === Number(p.id))
          .sort((a, b) => Number(a.index) - Number(b.index))
          .map((e) =>
            share(Number(e.billId), baseCents(e.paymentAmount, p.exchangeRate)),
          ),
      }),
    );
    input.vendorCredits = credits.map(
      (c: any): VendorCreditSource => ({
        id: Number(c.id),
        number: c.vendorCreditNumber ?? null,
        date: dateText(c.vendorCreditDate),
        vendorId: Number(c.vendorId),
        voided: voidSet('VendorCredit').has(Number(c.id)),
        applications: (applications as any[])
          .filter((a) => Number(a.vendorCreditId) === Number(c.id))
          .map((a) =>
            share(Number(a.billId), baseCents(a.amount, c.exchangeRate)),
          ),
      }),
    );
    return input;
  }
}
