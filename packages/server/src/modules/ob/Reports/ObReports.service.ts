import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { Bill } from '@/modules/Bills/models/Bill';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { AccountingBasisService } from '@/modules/FinancialStatements/common/AccountingBasisService';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  documentDimensionCondition,
  parseReportDimensionFilter,
} from '../Dimensions/dimensions.utils';
import { withReportDimensionFilter } from '../Dimensions/reportDimensionScope';
import {
  NOT_SPECIFIED_CONTACT,
  buildContactSummary,
  contactColumnKey,
  matchesContactFilter,
} from './contactSummary';
import {
  ContactSummaryQueryDto,
  DocumentListQueryDto,
  ObReportBaseQueryDto,
  OpenDocumentsQueryDto,
  ProfitLossByContactQueryDto,
  TransactionReportQueryDto,
} from './dtos/ObReports.dto';
import { LedgerRowsReader } from './LedgerRowsReader.service';
import {
  ZERO,
  milliTimesRate,
  milliToNumber,
  normalAmount,
  sumMilli,
  toMilli,
} from './money';
import { OpenDocument, buildOpenDocuments } from './openDocuments';
import {
  ColumnDef,
  PNL_ACCOUNT_TYPES,
  buildPnlColumns,
  sumByAccountAndColumn,
} from './pnlColumns';
import {
  AccountInfo,
  Basis,
  LedgerRow,
  ReportResult,
  ReportRow,
} from './report.types';
import {
  MAX_TRANSACTION_LINES,
  buildTransactionReport,
  byDate,
  openingsFromRows,
} from './transactionReport';
import { yearEndClosingRows } from './yearEndRows';
import { RETAINED_EARNINGS_SLUG } from '../YearEnd/YearEndLedger';
import { addDaysIso, fiscalYearContaining } from '../YearEnd/FiscalYear';

const DIMENSION_KEYS = [
  'classIds',
  'locationIds',
  'trackingOptionIds',
  'trackingUnassignedCategoryIds',
] as const;

const SALES_TYPES = ['income', 'other-income'];
const EXPENSE_TYPES = ['cost-of-goods-sold', 'expense', 'other-expense'];

/** Evenbooks C3: the standard reports the engine lacks (design/c3-reports.md). */
@Injectable()
export class ObReportsService {
  constructor(
    private readonly reader: LedgerRowsReader,
    private readonly basisService: AccountingBasisService,
    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(BillPayment.name)
    private readonly billPaymentModel: TenantModelProxy<typeof BillPayment>,
  ) {}

  private async common(q: ObReportBaseQueryDto) {
    const fromDate = q.fromDate
      ? moment(q.fromDate).format('YYYY-MM-DD')
      : moment().startOf('year').format('YYYY-MM-DD');
    const toDate = q.toDate
      ? moment(q.toDate).format('YYYY-MM-DD')
      : moment().endOf('year').format('YYYY-MM-DD');
    const basis = (await this.basisService.resolve(q.basis as any)) as Basis;
    const dimensionQuery: Record<string, number[]> = {};
    DIMENSION_KEYS.forEach((k) => {
      if (q[k]?.length) dimensionQuery[k] = q[k]!;
    });
    const dimension = parseReportDimensionFilter(dimensionQuery);
    return { fromDate, toDate, basis, dimension, dimensionQuery };
  }

  private static scopeIds(
    accounts: Map<number, AccountInfo>,
    types: string[] | null,
    exclude = false,
  ): number[] {
    return [...accounts.values()]
      .filter((a) => (types ? types.includes(a.accountType) !== exclude : true))
      .map((a) => a.id);
  }

  /** Transaction Detail by Account, P&L Detail, Transaction List…, and every drill-down. */
  public async transactions(
    q: TransactionReportQueryDto,
    opts: { maxRows?: number } = {},
  ): Promise<ReportResult> {
    const c = await this.common(q);
    const accounts = await this.reader.accounts();
    let accountIds: number[] | null = null;

    if (q.accountIds?.length) {
      accountIds =
        q.includeSubaccounts === false
          ? q.accountIds
          : LedgerRowsReader.withSubaccounts(accounts, q.accountIds);
    }
    const scope =
      q.accountScope === 'pnl'
        ? ObReportsService.scopeIds(accounts, PNL_ACCOUNT_TYPES)
        : q.accountScope === 'balance_sheet'
          ? ObReportsService.scopeIds(accounts, PNL_ACCOUNT_TYPES, true)
          : null;
    const typed = q.accountTypes?.length
      ? ObReportsService.scopeIds(accounts, q.accountTypes)
      : null;
    [scope, typed].forEach((ids) => {
      if (!ids) return;
      accountIds = accountIds
        ? accountIds.filter((id) => ids.includes(id))
        : ids;
    });
    // Balance-sheet style drill-downs pass no from_date: all history to to_date.
    const fromDate = q.fromDate ? c.fromDate : undefined;

    const maxRows = opts.maxRows ?? MAX_TRANSACTION_LINES;
    const filter = {
      fromDate,
      toDate: c.toDate,
      basis: c.basis,
      accountIds,
      transactionTypes: q.transactionTypes,
      projectIds: q.projectIds,
      dimension: c.dimension,
    };
    let rows: LedgerRow[];
    // Lines found in the database (rows holds at most maxRows of them).
    let totalRows: number;
    if (q.contactIds?.length || q.contactKind) {
      // The contact is attributed per transaction in code, so this filter
      // still reads every line of the period before the cap.
      rows = (await this.reader.read(filter)).filter((r) =>
        matchesContactFilter(r, q.contactIds, q.contactKind),
      );
      totalRows = rows.length;
    } else {
      const first = await this.reader.readFirst(filter, maxRows);
      rows = first.rows;
      totalRows = first.total;
    }
    const groupBy = q.groupBy ?? 'account';
    const layout = q.layout ?? 'lines';
    // B4 year-end roll: closed fiscal years' net income, as the Balance Sheet shows it in Retained Earnings.
    // Only for line layouts without a contact or transaction-type filter (the roll has neither), and only when
    // Retained Earnings is asked for (explicit account ids or the balance-sheet scope). An unfiltered report
    // already shows the closed years' income and expense lines, so the roll would count that profit twice.
    const retainedEarnings = [...accounts.values()].find(
      (a) => a.slug === RETAINED_EARNINGS_SLUG,
    );
    let closing: typeof rows = [];
    if (
      retainedEarnings &&
      layout === 'lines' &&
      !q.contactIds?.length &&
      !q.contactKind &&
      !q.transactionTypes?.length &&
      !q.projectIds?.length &&
      !!accountIds?.includes(retainedEarnings.id)
    ) {
      const startMonth = await this.reader.fiscalStartMonth();
      const currentStart = fiscalYearContaining(c.toDate, startMonth).from;
      const pnlIds = ObReportsService.scopeIds(accounts, PNL_ACCOUNT_TYPES);
      const pnlRows = await this.reader.read({
        toDate: addDaysIso(currentStart, -1),
        basis: c.basis,
        accountIds: pnlIds,
        dimension: c.dimension,
      });
      closing = yearEndClosingRows(
        pnlRows,
        retainedEarnings.id,
        startMonth,
        c.toDate,
      );
      const rolled = closing.filter((r) => !fromDate || r.date >= fromDate);
      rows = rows.concat(rolled);
      totalRows += rolled.length;
    }
    let openings;
    if (
      q.openingBalance &&
      fromDate &&
      layout === 'lines' &&
      groupBy === 'account'
    ) {
      const ids = accountIds ?? [...accounts.keys()];
      if (q.contactIds?.length || q.contactKind || q.projectIds?.length) {
        // The contact is attributed per transaction (not stored on every
        // line), so sum that contact's earlier lines the same way.
        const before = moment(fromDate).subtract(1, 'day').format('YYYY-MM-DD');
        const earlier = await this.reader.read({
          toDate: before,
          basis: c.basis,
          accountIds: ids,
          transactionTypes: q.transactionTypes,
          projectIds: q.projectIds,
          dimension: c.dimension,
        });
        openings = openingsFromRows(
          earlier.filter((r) =>
            matchesContactFilter(r, q.contactIds, q.contactKind),
          ),
          accounts,
          ids,
        );
      } else {
        openings = await this.reader.openingBalances(
          accounts,
          ids,
          fromDate,
          c.basis,
          c.dimension,
        );
      }
      if (retainedEarnings && openings.has(retainedEarnings.id)) {
        const before = closing.filter((r) => r.date < fromDate);
        openings.set(
          retainedEarnings.id,
          before.reduce(
            (sum, r) =>
              sum + normalAmount(r.debit, r.credit, retainedEarnings.normal),
            openings.get(retainedEarnings.id)!,
          ),
        );
      }
      // Keep accounts with a beginning balance or activity only.
      const active = new Set(rows.map((r) => r.accountId));
      if (totalRows > rows.length) {
        // Cut report: lines past the cap still count as activity.
        (await this.reader.accountIdsWithLines(filter)).forEach((id) =>
          active.add(id),
        );
      }
      [...openings.entries()].forEach(([id, v]) => {
        if (v === ZERO && !active.has(id)) openings.delete(id);
      });
    }
    // Cut to the shown lines before loading their transactions' other lines.
    rows = [...rows].sort(byDate).slice(0, maxRows);
    const transactionLines = await this.reader.transactionLines(rows, c.basis);
    const res = buildTransactionReport({
      rows,
      accounts,
      transactionLines,
      groupBy,
      layout,
      openings,
      maxRows,
      totalRows,
    });
    return {
      title:
        layout === 'transactions'
          ? 'Transaction List'
          : 'Transaction Detail by Account',
      query: {
        fromDate: fromDate ?? null,
        toDate: c.toDate,
        basis: c.basis,
        groupBy,
        layout,
      },
      columns: res.columns,
      rows: res.rows,
      totals: { amount: milliToNumber(res.total) },
      ...(res.truncated
        ? {
            truncated: { shown: res.shownLines, total: res.totalLines },
            notice: `This report is too long to show in full: showing the first ${res.shownLines.toLocaleString('en-US')} of ${res.totalLines.toLocaleString('en-US')} lines, so the totals cover those lines only. Narrow the dates or filters to see everything.`,
          }
        : {}),
    };
  }

  /** Profit and Loss by Customer (columns per customer, Not specified, Total). */
  public async profitLossByContact(
    q: ProfitLossByContactQueryDto,
  ): Promise<ReportResult> {
    const c = await this.common(q);
    const kind = q.contactKind ?? 'customer';
    const accounts = await this.reader.accounts();
    const pnlAccounts = [...accounts.values()].filter((a) =>
      PNL_ACCOUNT_TYPES.includes(a.accountType),
    );
    const rows = await this.reader.read({
      fromDate: c.fromDate,
      toDate: c.toDate,
      basis: c.basis,
      accountIds: pnlAccounts.map((a) => a.id),
      dimension: c.dimension,
    });
    const contacts = new Map<number, string>();
    rows.forEach((r) => {
      if (r.contactId && r.contactKind === kind)
        contacts.set(r.contactId, r.contactName ?? '');
    });
    const columns: ColumnDef[] = [
      ...[...contacts.entries()]
        .sort(([, a], [, b]) => a.localeCompare(b))
        .map(([id, name]) => ({
          key: `contact_${id}`,
          label: name,
          drill: { contactIds: [id], contactKind: kind },
        })),
      {
        key: 'not_specified',
        label: 'Not specified',
        drill: { contactIds: [NOT_SPECIFIED_CONTACT], contactKind: kind },
      },
    ];
    const sums = sumByAccountAndColumn(rows, accounts, (r) =>
      contactColumnKey(r, kind),
    );
    const built = buildPnlColumns(pnlAccounts, sums, {
      columns,
      showRows: q.showRows,
      drill: {
        fromDate: c.fromDate,
        toDate: c.toDate,
        basis: c.basis,
        dimension: c.dimensionQuery,
      },
    });
    return {
      title:
        kind === 'customer'
          ? 'Profit and Loss by Customer'
          : 'Profit and Loss by Vendor',
      query: {
        fromDate: c.fromDate,
        toDate: c.toDate,
        basis: c.basis,
        contactKind: kind,
      },
      columns: built.columns,
      rows: built.rows,
      totals: { netIncome: milliToNumber(sumMilli(built.netIncome.values())) },
    };
  }

  /** Sales / Income by Customer Summary, Expenses by Vendor Summary. */
  public async contactSummary(
    q: ContactSummaryQueryDto,
  ): Promise<ReportResult> {
    const c = await this.common(q);
    const accounts = await this.reader.accounts();
    const vendor = q.kind === 'expenses_by_vendor';
    const types = vendor ? EXPENSE_TYPES : SALES_TYPES;
    const accountIds = ObReportsService.scopeIds(accounts, types);
    const rows = await this.reader.read({
      fromDate: c.fromDate,
      toDate: c.toDate,
      basis: c.basis,
      accountIds,
      dimension: c.dimension,
    });
    const built = buildContactSummary(
      rows,
      accounts,
      vendor ? 'vendor' : 'customer',
      {
        label: vendor ? 'Vendor' : 'Customer',
        accountIds,
        drill: {
          fromDate: c.fromDate,
          toDate: c.toDate,
          basis: c.basis,
          dimension: c.dimensionQuery,
        },
      },
    );
    const titles = {
      sales_by_customer: 'Sales by Customer Summary',
      income_by_customer: 'Income by Customer Summary',
      expenses_by_vendor: 'Expenses by Vendor Summary',
    };
    return {
      title: titles[q.kind],
      query: {
        fromDate: c.fromDate,
        toDate: c.toDate,
        basis: c.basis,
        kind: q.kind,
      },
      columns: built.columns,
      rows: built.rows,
      totals: { total: milliToNumber(built.total) },
    };
  }

  /** Open Invoices, A/R Aging Detail, Collections, Unpaid Bills, A/P Aging Detail. */
  public async openDocuments(q: OpenDocumentsQueryDto): Promise<ReportResult> {
    const c = await this.common(q);
    const asDate = q.asDate
      ? moment(q.asDate).format('YYYY-MM-DD')
      : moment().format('YYYY-MM-DD');
    const invoice = q.type === 'invoice';

    const docs = await withReportDimensionFilter(c.dimension, async () => {
      const seen = new Map<number, any>();
      const model: any = invoice ? this.saleInvoiceModel() : this.billModel();
      const modifiers = invoice
        ? ['dueInvoicesFromDate', 'overdueInvoicesFromDate']
        : ['dueBillsFromDate', 'overdueBillsFromDate'];
      for (const modifier of modifiers) {
        const list = await model
          .query()
          .modify(modifier, asDate)
          .onBuild((b: any) => {
            if (q.contactIds?.length)
              b.whereIn(invoice ? 'customerId' : 'vendorId', q.contactIds);
          });
        list.forEach((d: any) => seen.set(d.id, d));
      }
      return [...seen.values()];
    });
    const contacts = await this.reader.contacts(
      docs.map((d) => (invoice ? d.customerId : d.vendorId)),
    );
    const list: OpenDocument[] = docs.map((d) => {
      const contactId = invoice ? d.customerId : d.vendorId;
      const contact = contacts.get(contactId);
      return {
        id: d.id,
        referenceType: invoice ? 'SaleInvoice' : 'Bill',
        date: moment(invoice ? d.invoiceDate : d.billDate).format('YYYY-MM-DD'),
        dueDate: d.dueDate ? moment(d.dueDate).format('YYYY-MM-DD') : null,
        number: (invoice ? d.invoiceNo : d.billNumber) ?? '',
        contactId,
        contactName: contact?.name ?? '',
        phone: contact?.phone ?? null,
        amount: toMilli(d.totalLocal),
        open: toMilli(d.dueAmountLocal),
      };
    });
    const built = buildOpenDocuments(list, {
      asDate,
      groupBy: q.groupBy ?? 'contact',
      overdueOnly: q.overdueOnly,
      withPhone: q.overdueOnly && invoice,
    });
    return {
      title: invoice
        ? q.overdueOnly
          ? 'Collections Report'
          : 'Open Invoices'
        : 'Unpaid Bills',
      query: {
        asDate,
        type: q.type,
        overdueOnly: Boolean(q.overdueOnly),
        groupBy: q.groupBy ?? 'contact',
      },
      columns: built.columns,
      rows: built.rows,
      totals: {
        openBalance: milliToNumber(built.totalOpen),
        amount: milliToNumber(built.totalAmount),
      },
    };
  }

  /** Invoice List, Bill Payment List. */
  public async documentList(q: DocumentListQueryDto): Promise<ReportResult> {
    const c = await this.common(q);
    const invoice = q.type === 'invoice';
    const rows: ReportRow[] = [];
    let total = ZERO;
    let totalOpen = ZERO;

    if (invoice) {
      // Class/Location: invoices with at least one matching ledger line.
      const docs = await withReportDimensionFilter(
        c.dimension,
        async () =>
          await this.saleInvoiceModel()
            .query()
            .modify('delivered')
            .whereBetween('invoiceDate', [c.fromDate, c.toDate])
            .onBuild((b) => {
              if (q.contactIds?.length) b.whereIn('customerId', q.contactIds);
            })
            .orderBy('invoiceDate')
            .orderBy('id'),
      );
      const contacts = await this.reader.contacts(
        docs.map((d) => d.customerId),
      );
      docs.forEach((d) => {
        const amount = toMilli(d.totalLocal);
        const open = toMilli(d.dueAmountLocal);
        total += amount;
        totalOpen += open;
        rows.push({
          id: `SaleInvoice_${d.id}`,
          rowType: 'data',
          cells: {
            date: moment(d.invoiceDate).format('YYYY-MM-DD'),
            num: d.invoiceNo ?? '',
            name: contacts.get(d.customerId)?.name ?? '',
            due_date: d.dueDate ? moment(d.dueDate).format('YYYY-MM-DD') : '',
            amount: milliToNumber(amount),
            open_balance: milliToNumber(open),
          },
          link: { referenceType: 'SaleInvoice', referenceId: d.id },
        });
      });
      rows.push({
        id: 'grand_total',
        rowType: 'grand_total',
        cells: {
          date: 'TOTAL',
          amount: milliToNumber(total),
          open_balance: milliToNumber(totalOpen),
        },
      });
      return {
        title: 'Invoice List',
        query: { fromDate: c.fromDate, toDate: c.toDate, type: q.type },
        columns: [
          { key: 'date', label: 'Date', type: 'date' },
          { key: 'num', label: 'No.', type: 'text' },
          { key: 'name', label: 'Customer', type: 'text' },
          { key: 'due_date', label: 'Due date', type: 'date' },
          { key: 'amount', label: 'Amount', type: 'money' },
          { key: 'open_balance', label: 'Open balance', type: 'money' },
        ],
        rows,
        totals: {
          amount: milliToNumber(total),
          openBalance: milliToNumber(totalOpen),
        },
      };
    }
    const accounts = await this.reader.accounts();
    const payments = await this.billPaymentModel()
      .query()
      .whereBetween('paymentDate', [c.fromDate, c.toDate])
      .onBuild((b) => {
        if (q.contactIds?.length) b.whereIn('vendorId', q.contactIds);
        if (c.dimension) {
          // Bill payments have no dimension query builder: same condition as
          // documents (any ledger line of the payment matches).
          const cond = documentDimensionCondition(
            c.dimension,
            'BillPayment',
            'bills_payments.id',
          );
          b.whereRaw(cond.sql, cond.bindings);
        }
      })
      .orderBy('paymentDate')
      .orderBy('id');
    const contacts = await this.reader.contacts(
      payments.map((p) => p.vendorId),
    );
    payments.forEach((p) => {
      const amount = milliTimesRate(p.amount, p.exchangeRate);
      total += amount;
      rows.push({
        id: `BillPayment_${p.id}`,
        rowType: 'data',
        cells: {
          date: moment(p.paymentDate).format('YYYY-MM-DD'),
          num: p.paymentNumber || p.reference || '',
          name: contacts.get(p.vendorId)?.name ?? '',
          account: accounts.get(p.paymentAccountId)?.name ?? '',
          amount: milliToNumber(amount),
        },
        link: { referenceType: 'BillPayment', referenceId: p.id },
      });
    });
    rows.push({
      id: 'grand_total',
      rowType: 'grand_total',
      cells: { date: 'TOTAL', amount: milliToNumber(total) },
    });
    return {
      title: 'Bill Payment List',
      query: { fromDate: c.fromDate, toDate: c.toDate, type: q.type },
      columns: [
        { key: 'date', label: 'Date', type: 'date' },
        { key: 'num', label: 'No.', type: 'text' },
        { key: 'name', label: 'Vendor', type: 'text' },
        { key: 'account', label: 'Payment account', type: 'text' },
        { key: 'amount', label: 'Amount', type: 'money' },
      ],
      rows,
      totals: { amount: milliToNumber(total) },
    };
  }
}
