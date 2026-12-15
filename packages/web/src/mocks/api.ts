/**
 * MOCK DATA LAYER: the sample-data source for demo sessions ("Explore with sample data").
 *
 * `mockSource` implements the same `DataSource` as the engine (`src/data/engine`), so every screen works without
 * a server. State lives in memory and resets on reload. Fixture names are invented; amounts are integer cents.
 */
import type { DataSource } from '@/data/source';
import { makeFindFixMock } from './find-fix';
import type {
  CustomerDeposit,
  CustomerDetail,
  CustomerInput,
  DepositAccount,
  InvoiceDetail,
  InvoiceInput,
  InvoiceSummary,
  PaymentSummary,
} from '@/data/types';
import { addDays, todayIso } from '@/lib/dates';
import { computeInvoiceTotals, lineAmount } from '@/lib/money';
import { BUILTIN_TERMS } from '@/lib/terms';
import { BANK_ACCOUNTS, FEED, type FeedStatus, type FeedTxn } from './fixtures/banking';
import { CUSTOMERS, PRODUCTS, TAX_RATES, type Customer } from './fixtures/customers';
import { NOTIFICATIONS, ORGANIZATIONS } from './fixtures/company';
import * as dash from './fixtures/dashboard';
import { resetYearEndMock, yearEndMock } from './year-end';
import { PNL_SECTIONS } from './fixtures/profit-and-loss';
import { purchasesMock } from './purchases';
import { makeRecurringMock, resetRecurringMock } from './recurring';
import { mockPreferences, slice3Mock } from './slice3';
import { resetSalesTaxMock, salesTaxMock } from './sales-tax';
import { reportsMock, resetReportsMock } from './reports';
import { resetVendor1099Mock, vendor1099Mock } from './vendor1099';
import { projectsMock, resetProjectsMock } from './projects';
import { billableMock, billMockCharges, resetBillableMock } from './billable';
import { budgetReport, budgetsMock, resetBudgetsMock } from './budgets';
import { mileageMock, resetMileageMock } from './mileage';
import { purchaseOrdersMock, resetPurchaseOrdersMock } from './purchase-orders';
import { fxMock, resetFxMock } from './fx';
import { rateOnDate } from '@/features/currencies/doc-fx';
import { homeCents } from '@/lib/fx';

const latency = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

let feed: FeedTxn[] = structuredClone(FEED);
let nextInvoiceNo = 1043;
let customers: Customer[] = structuredClone(CUSTOMERS);
let details = new Map<string, CustomerDetail>();
let invoices: InvoiceDetail[] = seedInvoices();
let payments: PaymentSummary[] = [];
let deposits: CustomerDeposit[] = [];
let seq = 100;

/** One open invoice per customer with a balance, so balances, overdue amounts and Receive payment agree. */
function seedInvoices(): InvoiceDetail[] {
  const today = todayIso();
  let no = 1030;
  return CUSTOMERS.filter((c) => c.openBalance > 0).map((c) => {
    const overdue = c.overdueBalance > 0;
    const invoiceDate = addDays(today, overdue ? -75 : -10);
    return {
      id: `inv${no}`,
      invoiceNo: String(no++),
      customerId: c.id,
      customerName: c.displayName,
      invoiceDate,
      dueDate: addDays(invoiceDate, 30),
      total: c.openBalance,
      balance: c.openBalance,
      paid: 0,
      delivered: true,
      termId: 'net_30',
      poNumber: '',
      message: '',
      discount: null,
      lines: [
        {
          productId: 'p5',
          description: 'Event services',
          qty: 1,
          rate: c.openBalance / 100,
          amount: c.openBalance,
          taxRateId: null,
        },
      ],
      subtotal: c.openBalance,
    };
  });
}

function detailFor(c: Customer): CustomerDetail {
  const existing = details.get(c.id);
  if (existing) return { ...existing, ...c };
  const [line1 = '', cityLine = ''] = c.billingAddress.split('\n');
  return {
    ...c,
    contactType: c.company ? 'business' : 'individual',
    billing: { line1, city: cityLine },
    shipping: {},
    profileStatus: 'ok',
    profile: {
      termId: c.termId ?? null,
      parentId: null,
      billWithParent: false,
      taxExempt: false,
      taxExemptReason: null,
      taxExemptionDetails: null,
      creditLimit: null,
      depth: 0,
      subCustomerIds: [],
      openBalanceWithSubCustomers: c.openBalance,
      availableCredit: null,
    },
  };
}

function recomputeBalances() {
  const today = todayIso();
  customers = customers.map((c) => {
    const open = invoices.filter((i) => i.customerId === c.id);
    return {
      ...c,
      openBalance: open.reduce((s, i) => s + i.balance, 0),
      overdueBalance: open.filter((i) => i.dueDate < today).reduce((s, i) => s + i.balance, 0),
    };
  });
}

const summary = ({
  lines: _l,
  termId: _t,
  poNumber: _p,
  message: _m,
  discount: _d,
  subtotal: _s,
  ...s
}: InvoiceDetail): InvoiceSummary => s;

const DEPOSIT_ACCOUNTS: DepositAccount[] = [
  { id: 'undeposited', name: 'Undeposited Funds', isUndepositedFunds: true },
  ...BANK_ACCOUNTS.map((a) => ({ id: a.id, name: a.name, isUndepositedFunds: false })),
];

export const mockSource: DataSource = {
  capabilities: () => latency({ customerProfiles: true, customerProfilesUnavailable: false }),
  // Sample data: the demo user can do everything.
  abilities: () => latency([{ subject: 'all', action: 'manage' }]),
  listTotals: () =>
    // Sample receipts and credit memos never reach LIST_LIMIT.
    latency({
      customers: customers.length,
      invoices: invoices.length,
      payments: payments.length,
      salesReceipts: 0,
      creditMemos: 0,
    }),
  baseCurrency: () => latency('USD'),
  customers: () => latency(customers),
  customer: (id) => {
    const c = customers.find((x) => x.id === id);
    return c ? latency(detailFor(c)) : Promise.reject(new Error('Customer not found'));
  },
  saveCustomer: (id, input: CustomerInput, opts) => {
    const cid = id ?? `c${++seq}`;
    const prev = customers.find((x) => x.id === cid);
    const c: Customer = {
      id: cid,
      displayName: input.displayName.trim(),
      company: input.company || undefined,
      email: input.email || undefined,
      phone: input.phone || undefined,
      billingAddress: [input.billing.line1, input.billing.city].filter(Boolean).join('\n'),
      termId: opts.saveProfile ? (input.profile.termId ?? undefined) : prev?.termId,
      customerType: input.contactType === 'business' ? 'Business' : 'Individual',
      openBalance: prev?.openBalance ?? 0,
      overdueBalance: prev?.overdueBalance ?? 0,
      estimates: prev?.estimates ?? 0,
      unbilled: prev?.unbilled ?? 0,
      recentlyPaid: prev?.recentlyPaid ?? 0,
      active: input.active,
      currency: prev?.currency ?? input.currency,
    };
    const prevDetail = prev ? detailFor(prev) : undefined;
    customers = prev ? customers.map((x) => (x.id === cid ? c : x)) : [...customers, c];
    details.set(cid, {
      ...c,
      salutation: input.salutation,
      firstName: input.firstName,
      lastName: input.lastName,
      mobile: input.mobile,
      website: input.website,
      note: input.note,
      contactType: input.contactType,
      billing: input.billing,
      shipping: input.shipping,
      profileStatus: 'ok',
      // Like the engine source: the profile is written only when the form showed it.
      profile: !opts.saveProfile
        ? (prevDetail?.profile ?? null)
        : {
            ...input.profile,
            depth: input.profile.parentId ? 1 : 0,
            subCustomerIds: [],
            openBalanceWithSubCustomers: c.openBalance,
            availableCredit:
              input.profile.creditLimit === null ? null : input.profile.creditLimit - c.openBalance,
          },
    });
    return latency({ id: cid });
  },
  setCustomerActive: (id, active) => {
    customers = customers.map((c) => (c.id === id ? { ...c, active } : c));
    return latency(undefined, 60);
  },
  paymentTerms: () => latency(BUILTIN_TERMS),
  products: () => latency(PRODUCTS),
  taxRates: () => latency(TAX_RATES),
  invoices: (opts = {}) =>
    latency(
      invoices
        .filter((i) => !opts.customerId || i.customerId === opts.customerId)
        .map(summary)
        .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate)),
    ),
  invoice: (id) => {
    const inv = invoices.find((i) => i.id === id);
    return inv ? latency(inv) : Promise.reject(new Error('Invoice not found'));
  },
  saveInvoice: (id, input: InvoiceInput) => {
    // G39: the next number carries the Settings prefix; saving it (or a blank number) moves the counter on.
    const autoNo = `${mockPreferences().invoicePrefix}${nextInvoiceNo}`;
    const invoiceNo = input.invoiceNo.trim() || autoNo;
    if (!id && invoiceNo === autoNo) nextInvoiceNo++;
    const lines = input.lines.map((l) => ({ ...l, amount: lineAmount(l.qty, l.rate * 100) }));
    const taxRateId = input.lines.find((l) => l.taxRateId)?.taxRateId;
    const t = computeInvoiceTotals({
      lines: lines.map((l) => ({ amount: l.amount, taxable: Boolean(l.taxRateId) })),
      discount: input.discount
        ? {
            kind: input.discount.kind,
            value:
              input.discount.kind === 'percent'
                ? input.discount.value
                : Math.round(input.discount.value * 100),
          }
        : { kind: 'value', value: 0 },
      taxRatePercent: TAX_RATES.find((r) => r.id === taxRateId)?.rate ?? 0,
    });
    const prev = invoices.find((i) => i.id === id);
    // M8 P9b: like the engine, a written-off invoice can't be edited until the write-off is cancelled.
    if (prev?.writtenOff) {
      return Promise.reject(
        new Error(
          'This invoice was written off as bad debt. Cancel the write-off first, then edit the invoice.',
        ),
      );
    }
    const paid = prev?.paid ?? 0;
    const invoiceId = id ?? `inv${++seq}`;
    // M7-3b: picked billable expenses are billed and added to the total (the engine adds them as lines).
    const billed = input.billableCharges?.length
      ? billMockCharges(input.billableCharges, input.customerId, invoiceId)
      : 0;
    const total = t.total + billed;
    const inv: InvoiceDetail = {
      id: invoiceId,
      invoiceNo,
      customerId: input.customerId,
      customerName: customers.find((c) => c.id === input.customerId)?.displayName ?? '',
      invoiceDate: input.invoiceDate,
      dueDate: input.dueDate,
      total,
      balance: total - paid - (prev?.writtenOff?.amount ?? 0),
      paid,
      delivered: true,
      writtenOff: prev?.writtenOff ?? null,
      termId: input.termId ?? null,
      poNumber: input.poNumber,
      message: input.message,
      discount: input.discount,
      lines,
      subtotal: t.subtotal + billed,
    };
    invoices = prev ? invoices.map((i) => (i.id === inv.id ? inv : i)) : [...invoices, inv];
    recomputeBalances();
    return latency({ id: inv.id, invoiceNo });
  },
  openInvoices: (customerId) =>
    latency(
      invoices
        .filter((i) => i.customerId === customerId && i.balance > 0)
        .map(({ id, invoiceNo, invoiceDate, dueDate, total, balance }) => ({
          id,
          invoiceNo,
          invoiceDate,
          dueDate,
          total,
          balance,
        })),
    ),
  depositAccounts: () => latency(DEPOSIT_ACCOUNTS),
  payments: (opts = {}) =>
    latency(payments.filter((p) => !opts.customerId || p.customerId === opts.customerId)),
  savePayment: (input) => {
    for (const e of input.entries) {
      invoices = invoices.map((i) =>
        i.id === e.invoiceId ? { ...i, balance: i.balance - e.amount, paid: i.paid + e.amount } : i,
      );
    }
    recomputeBalances();
    const p: PaymentSummary = {
      id: `pay${++seq}`,
      paymentNo: String(seq),
      customerId: input.customerId,
      paymentDate: input.paymentDate,
      amount: input.amount,
    };
    payments = [...payments, p];
    customers = customers.map((c) =>
      c.id === input.customerId ? { ...c, recentlyPaid: c.recentlyPaid + 1 } : c,
    );
    return latency({ id: p.id, paymentNo: p.paymentNo });
  },
  ...purchasesMock,

  // B1 customer deposits: the same rules as the engine, in memory.
  customerDepositSettings: () => latency({ liabilityAccountId: 'custdep' }),
  customerDeposits: (opts = {}) =>
    latency(
      deposits
        .filter((d) => !opts.customerId || d.customerId === opts.customerId)
        .filter((d) => !opts.onlyOpen || (d.status !== 'voided' && d.remaining > 0))
        .sort((a, b) => b.depositDate.localeCompare(a.depositDate) || b.id.localeCompare(a.id)),
    ),
  customerDeposit: (id) => {
    const d = deposits.find((x) => x.id === id);
    return d ? latency(d) : Promise.reject(new Error('The customer deposit was not found.'));
  },
  saveCustomerDeposit: (input) => {
    if (input.amount <= 0) return Promise.reject(new Error('The amount must be more than zero.'));
    const d: CustomerDeposit = {
      id: `dep${++seq}`,
      customerId: input.customerId,
      customerName: customers.find((c) => c.id === input.customerId)?.displayName ?? '',
      depositDate: input.depositDate,
      referenceNo: input.referenceNo,
      paymentMethod: input.paymentMethod,
      memo: input.memo,
      depositAccountId: input.depositAccountId,
      liabilityAccountId: input.liabilityAccountId ?? 'custdep',
      amount: input.amount,
      applied: 0,
      refunded: 0,
      remaining: input.amount,
      status: 'open',
      allocations: [],
    };
    deposits = [...deposits, d];
    return latency(d);
  },
  applyCustomerDeposit: (id, input) => {
    const d = deposits.find((x) => x.id === id);
    if (!d || d.status === 'voided') return Promise.reject(new Error('The customer deposit was not found.'));
    const entries = input.entries.filter((e) => e.amount > 0);
    const total = entries.reduce((s, e) => s + e.amount, 0);
    if (!entries.length || total > d.remaining)
      return Promise.reject(new Error('The amount is more than the unused part of the deposit.'));
    for (const e of entries) {
      const inv = invoices.find((i) => i.id === e.invoiceId);
      if (!inv || inv.customerId !== d.customerId || e.amount > inv.balance)
        return Promise.reject(new Error('The amount is more than the invoice balance due.'));
    }
    invoices = invoices.map((i) => {
      const e = entries.find((x) => x.invoiceId === i.id);
      return e ? { ...i, balance: i.balance - e.amount, paid: i.paid + e.amount } : i;
    });
    recomputeBalances();
    return latency(
      updateDeposit(
        id,
        entries.map((e) => ({
          id: `alloc${++seq}`,
          type: 'invoice' as const,
          invoiceId: e.invoiceId,
          accountId: null,
          date: input.date,
          amount: e.amount,
          referenceNo: '',
          voided: false,
        })),
      ),
    );
  },
  refundCustomerDeposit: (id, input) => {
    const d = deposits.find((x) => x.id === id);
    if (!d || d.status === 'voided') return Promise.reject(new Error('The customer deposit was not found.'));
    if (input.amount <= 0 || input.amount > d.remaining)
      return Promise.reject(new Error('The amount is more than the unused part of the deposit.'));
    return latency(
      updateDeposit(id, [
        {
          id: `alloc${++seq}`,
          type: 'refund',
          invoiceId: null,
          accountId: input.accountId,
          date: input.date,
          amount: input.amount,
          referenceNo: input.referenceNo,
          voided: false,
        },
      ]),
    );
  },
  voidCustomerDeposit: (id) => {
    const d = deposits.find((x) => x.id === id);
    if (!d) return Promise.reject(new Error('The customer deposit was not found.'));
    if (d.allocations.some((a) => !a.voided))
      return Promise.reject(new Error('Void the applications and refunds of this deposit first.'));
    deposits = deposits.map((x) => (x.id === id ? { ...x, status: 'voided' } : x));
    return latency(deposits.find((x) => x.id === id)!);
  },
  voidDepositAllocation: (allocationId) => {
    const d = deposits.find((x) => x.allocations.some((a) => a.id === allocationId));
    const alloc = d?.allocations.find((a) => a.id === allocationId);
    if (!d || !alloc || alloc.voided)
      return Promise.reject(new Error('The deposit application or refund was not found.'));
    if (alloc.type === 'invoice') {
      invoices = invoices.map((i) =>
        i.id === alloc.invoiceId
          ? { ...i, balance: i.balance + alloc.amount, paid: i.paid - alloc.amount }
          : i,
      );
      recomputeBalances();
    }
    deposits = deposits.map((x) =>
      x.id === d.id
        ? summarizeMockDeposit({
            ...x,
            allocations: x.allocations.map((a) => (a.id === allocationId ? { ...a, voided: true } : a)),
          })
        : x,
    );
    return latency(deposits.find((x) => x.id === d.id)!);
  },
  ...yearEndMock,
  ...makeRecurringMock((source) =>
    source.txnType === 'invoice'
      ? mockSource.saveInvoice(null, source.input)
      : source.txnType === 'bill'
        ? mockSource.saveBill(null, source.input)
        : source.txnType === 'journal_entry'
          ? mockSource.saveJournal(null, source.input)
          : mockSource.saveExpense(null, source.input),
  ),
  ...slice3Mock,
  // G39: the sample invoice numbering follows the invoices already saved, as the engine's does.
  preferences: async () => ({
    ...(await slice3Mock.preferences()),
    invoiceNextNumber: String(nextInvoiceNo),
  }),
  savePreferences: async (patch) => {
    const n = Number(patch.invoiceNextNumber);
    if (patch.invoiceNextNumber !== undefined && Number.isInteger(n) && n > 0) nextInvoiceNo = n;
    return slice3Mock.savePreferences(patch);
  },
  ...salesTaxMock,
  ...reportsMock,
  ...vendor1099Mock,
  ...projectsMock,
  ...billableMock,
  // Budget reports come from the in-memory budgets (M7.4c).
  report: (key, title, params) =>
    key === 'budget-overview' || key === 'budget-vs-actuals'
      ? latency(budgetReport(key, title, params), 80)
      : reportsMock.report(key, title, params),
  ...budgetsMock,
  ...mileageMock,
  // Sample data has no online (card or bank) payments, so there is nothing to refund.
  onlinePayments: () => latency([]),
  refundOnlinePayment: () => Promise.reject(new Error('Sample data has no online payments to refund.')),
  onlineRefunds: () => latency([]),
  onlineFees: () => latency([]),
  ...purchaseOrdersMock,
  onlineFeePayments: () => latency([]),
  voidOnlineFee: () => Promise.reject(new Error('Sample data has no processing fees to void.')),
  invoiceViews: () => latency([]),
  // M8 P9b (G22): write-off in memory (the sample company has no ledger to post to).
  writeOffInvoice: (id, input) => {
    const inv = invoices.find((i) => i.id === id);
    if (!inv) return Promise.reject(new Error('Invoice not found'));
    if (inv.writtenOff) return Promise.reject(new Error('This invoice is already written off.'));
    if (inv.balance <= 0) return Promise.reject(new Error('The invoice has no open balance to write off.'));
    if (input.date < inv.invoiceDate)
      return Promise.reject(new Error('The write-off date cannot be before the invoice date.'));
    const writtenOff = { amount: inv.balance, date: input.date, expenseAccountId: input.expenseAccountId };
    invoices = invoices.map((i) => (i.id === id ? { ...i, balance: 0, writtenOff } : i));
    recomputeBalances();
    return latency(undefined);
  },
  cancelInvoiceWriteOff: (id) => {
    const inv = invoices.find((i) => i.id === id);
    if (!inv?.writtenOff) return Promise.reject(new Error('This invoice is not written off.'));
    const amount = inv.writtenOff.amount;
    invoices = invoices.map((i) =>
      i.id === id ? { ...i, balance: i.balance + amount, writtenOff: null } : i,
    );
    recomputeBalances();
    return latency(undefined);
  },
  // M8-FX slice 2: multi-currency starts off.
  ...fxMock,
  // M8-FX fx-3b: the engine's R5 default over the sample rates; open documents from the sample lists, each in its
  // contact's currency (bills: their own), converted at the stored rate for display; the preview computes nothing.
  resolveExchangeRate: async (code, date) => rateOnDate(await mockSource.exchangeRates(), code, date),
  fxOpenDocuments: async (kind, opts) => {
    const home = ((await mockSource.fxSettings())?.baseCurrency ?? 'USD').toUpperCase();
    const want = opts.currency?.toUpperCase();
    const rates = await mockSource.exchangeRates();
    const rows =
      kind === 'receive'
        ? opts.contactId
          ? (await mockSource.openInvoices(opts.contactId)).map((i) => ({
              id: i.id,
              number: i.invoiceNo,
              date: i.invoiceDate,
              dueDate: i.dueDate,
              total: i.total,
              due: i.balance,
              currency: want ?? home,
            }))
          : []
        : (await mockSource.openBills())
            .filter((b) => !opts.contactId || b.vendorId === opts.contactId)
            .map((b) => ({
              id: b.id,
              number: b.billNo,
              date: b.billDate,
              dueDate: b.dueDate,
              total: b.total,
              due: b.balance,
              currency: (b.currency ?? home).toUpperCase(),
            }));
    return rows
      .filter((r) => !want || r.currency === want)
      .map((r) => {
        const rate = r.currency === home ? '1' : (rateOnDate(rates, r.currency, r.date) ?? '1');
        return { ...r, exchangeRate: rate, dueHome: homeCents(r.due, rate) ?? r.due };
      });
  },
  paymentFxPreview: async () => latency({ exchangeRate: null, currency: null, gainLoss: null }),
  // M8 P6 find and fix transactions.
  ...makeFindFixMock(() => mockSource),
};

function summarizeMockDeposit(d: CustomerDeposit): CustomerDeposit {
  const live = d.allocations.filter((a) => !a.voided);
  const applied = live.filter((a) => a.type === 'invoice').reduce((s, a) => s + a.amount, 0);
  const refunded = live.filter((a) => a.type === 'refund').reduce((s, a) => s + a.amount, 0);
  const remaining = d.amount - applied - refunded;
  const status =
    d.status === 'voided'
      ? 'voided'
      : remaining <= 0
        ? 'closed'
        : applied + refunded > 0
          ? 'partially_applied'
          : 'open';
  return { ...d, applied, refunded, remaining, status };
}

function updateDeposit(id: string, added: CustomerDeposit['allocations']): CustomerDeposit {
  deposits = deposits.map((x) =>
    x.id === id ? summarizeMockDeposit({ ...x, allocations: [...x.allocations, ...added] }) : x,
  );
  return deposits.find((x) => x.id === id)!;
}

/** Phase 1 sample-only calls (dashboard, banking, reports) that have no engine wiring yet. */
export const mockApi = {
  organizations: () => latency(ORGANIZATIONS),
  notifications: () => latency(NOTIFICATIONS),

  dashboard: () =>
    latency({
      bankAccounts: BANK_ACCOUNTS.map((a) => ({
        ...a,
        toReview: feed.filter((f) => f.accountId === a.id && f.status === 'review').length,
      })),
      pnl: dash.PROFIT_AND_LOSS_WIDGET,
      expenses: dash.EXPENSE_CATEGORIES,
      invoices: dash.INVOICES_WIDGET,
      sales: dash.SALES_TREND,
      arAging: dash.AR_AGING,
      apAging: dash.AP_AGING,
    }),

  bankAccounts: () =>
    latency(
      BANK_ACCOUNTS.map((a) => ({
        ...a,
        toReview: feed.filter((f) => f.accountId === a.id && f.status === 'review').length,
      })),
    ),
  feed: (accountId: string) => latency(feed.filter((f) => f.accountId === accountId)),
  setFeedStatus: (ids: string[], status: FeedStatus, result?: string) => {
    feed = feed.map((f) =>
      ids.includes(f.id) ? { ...f, status, result: status === 'review' ? undefined : result } : f,
    );
    return latency(true, 60);
  },
  deleteFeed: (ids: string[]) => {
    feed = feed.filter((f) => !ids.includes(f.id));
    return latency(true, 60);
  },

  profitAndLoss: () => latency(PNL_SECTIONS),
};

/** Test helper: reset in-memory state. */
export function resetMockState(): void {
  resetYearEndMock();
  resetSalesTaxMock();
  feed = structuredClone(FEED);
  nextInvoiceNo = 1043;
  customers = structuredClone(CUSTOMERS);
  details = new Map();
  invoices = seedInvoices();
  payments = [];
  deposits = [];
  seq = 100;
  resetRecurringMock();
  resetReportsMock();
  resetVendor1099Mock();
  resetProjectsMock();
  resetBillableMock();
  resetBudgetsMock();
  resetMileageMock();
  resetPurchaseOrdersMock();
  resetFxMock();
}

export { mockOnboarding } from './onboarding';
