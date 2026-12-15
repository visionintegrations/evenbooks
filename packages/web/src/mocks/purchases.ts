/**
 * MOCK DATA LAYER for expenses, bills, pay bills and the chart of accounts (demo sessions). In memory; resets on
 * reload. Spread into `mockSource` in `./api.ts`.
 */
import type { DataSource } from '@/data/source';
import type {
  Account,
  AccountTypeInfo,
  BillDetail,
  BillPaymentSummary,
  VendorDetail,
  DetailType,
  Dimensions,
  ExpenseDetail,
  Vendor,
} from '@/data/types';
import { groupByVendor } from '@/features/bills/pay-bills';
import { lineAmount } from '@/lib/money';
import { syncMockCharges } from './billable';
import { receiveMockPoLines } from './purchase-orders';
import { consumeMockVendorCredits } from './vendor-credits';
import { CUSTOMERS } from './fixtures/customers';
import { ACCOUNTS, PURCHASE_PRODUCTS, VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

let vendors: Vendor[] = structuredClone(VENDORS);
let accounts: Account[] = structuredClone(ACCOUNTS);
let expenses: ExpenseDetail[] = [];
let bills: BillDetail[] = [];
let billPayments: BillPaymentSummary[] = [];
const vendorDetails = new Map<string, VendorDetail>();
let seq = 500;

const ACCOUNT_TYPES: AccountTypeInfo[] = [
  ['cash', 'Cash', 'asset', true],
  ['bank', 'Bank', 'asset', true],
  ['accounts-receivable', 'Accounts Receivable', 'asset', true],
  ['inventory', 'Inventory', 'asset', true],
  ['other-current-asset', 'Other Current Asset', 'asset', true],
  ['fixed-asset', 'Fixed Asset', 'asset', true],
  ['non-current-asset', 'Non-Current Asset', 'asset', true],
  ['accounts-payable', 'Accounts Payable', 'liability', true],
  ['credit-card', 'Credit Card', 'liability', true],
  ['tax-payable', 'Tax Payable', 'liability', true],
  ['other-current-liability', 'Other Current Liability', 'liability', true],
  ['long-term-liability', 'Long Term Liability', 'liability', true],
  ['non-current-liability', 'Non-Current Liability', 'liability', true],
  ['equity', 'Equity', 'equity', true],
  ['income', 'Income', 'income', false],
  ['other-income', 'Other Income', 'income', false],
  ['cost-of-goods-sold', 'Cost of Goods Sold', 'expense', false],
  ['expense', 'Expense', 'expense', false],
  ['other-expense', 'Other Expense', 'expense', false],
].map(([key, label, rootType, balanceSheet]) => ({
  key: key as string,
  label: label as string,
  rootType: rootType as string,
  balanceSheet: balanceSheet as boolean,
}));

const dt = (
  key: string,
  label: string,
  accountTypes: string[],
  description: string,
  isDefaultFor: string[] = [],
) => ({
  key,
  label,
  accountTypes,
  description,
  isDefaultFor,
});
/** A short sample of the A3 catalogue (the engine has the full list). */
const DETAIL_TYPES: DetailType[] = [
  dt('cash_on_hand', 'Cash on hand', ['cash', 'bank'], 'Cash kept on the premises.', ['cash']),
  dt('checking', 'Checking', ['cash', 'bank'], 'A business checking account.', ['bank']),
  dt('savings', 'Savings', ['cash', 'bank'], 'Money set aside in a savings account.'),
  dt(
    'undeposited_funds',
    'Undeposited funds',
    ['cash', 'other-current-asset'],
    'Payments received and not yet deposited.',
  ),
  dt('credit_card', 'Credit card', ['credit-card'], 'A business credit card.', ['credit-card']),
  dt('service_fee_income', 'Service/fee income', ['income'], 'Income from services you provide.', ['income']),
  dt(
    'rent_or_lease_of_buildings',
    'Rent or lease of buildings',
    ['expense'],
    'Rent for offices and storage.',
  ),
  dt('supplies_materials', 'Supplies & materials', ['expense'], 'Supplies used in the business.'),
  dt('auto', 'Auto', ['expense'], 'Vehicle costs: fuel, repairs, insurance.'),
  dt('other_business_expenses', 'Other business expenses', ['expense'], 'Expenses that fit nowhere else.', [
    'expense',
  ]),
  dt(
    'equipment_rental_cos',
    'Equipment rental – COS',
    ['cost-of-goods-sold'],
    'Equipment rented to deliver a sale.',
    ['cost-of-goods-sold'],
  ),
];

const NO_DIMS: Dimensions = {
  classes: {
    enabled: true,
    categoryId: 'cls',
    perTransaction: false,
    options: [
      { id: 'cl1', name: 'Events' },
      { id: 'cl2', name: 'Rentals' },
    ],
  },
  locations: {
    enabled: true,
    categoryId: 'loc',
    label: 'Location',
    options: [
      { id: 'lo1', name: 'North yard' },
      { id: 'lo2', name: 'South yard' },
    ],
  },
};

const contactName = (id: string) =>
  vendors.find((x) => x.id === id)?.displayName ?? CUSTOMERS.find((c) => c.id === id)?.displayName ?? '';
const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? '';

function adjustBalance(accountId: string, delta: number) {
  accounts = accounts.map((a) => (a.id === accountId ? { ...a, balance: (a.balance ?? 0) + delta } : a));
}

/** Spending from an account: a credit card (liability) balance rises, a bank balance falls. */
const spendEffect = (accountId: string, total: number) =>
  accounts.find((a) => a.id === accountId)?.accountType === 'credit-card' ? total : -total;

function recomputeVendors() {
  vendors = vendors.map((v) => ({
    ...v,
    openBalance: bills.filter((b) => b.vendorId === v.id).reduce((s, b) => s + b.balance, 0),
  }));
}

const billSummary = ({ memo: _m, locationId: _l, categoryLines: _c, itemLines: _i, ...s }: BillDetail) => s;
const expenseSummary = ({ memo: _m, locationId: _l, lines: _x, ...s }: ExpenseDetail) => s;

type PurchasesMock = Pick<
  DataSource,
  | 'dimensions'
  | 'vendors'
  | 'quickAddVendor'
  | 'purchaseProducts'
  | 'accounts'
  | 'accountTypes'
  | 'detailTypes'
  | 'saveAccount'
  | 'setAccountActive'
  | 'expenses'
  | 'expense'
  | 'saveExpense'
  | 'bills'
  | 'bill'
  | 'saveBill'
  | 'openBills'
  | 'payBills'
  | 'allVendors'
  | 'vendor'
  | 'saveVendor'
  | 'setVendorActive'
  | 'billPayments'
>;

function vendorDetailFor(v: Vendor): VendorDetail {
  const saved = vendorDetails.get(v.id);
  if (saved) return { ...saved, ...v };
  const [, line1 = '', cityLine = ''] = v.mailingAddress.split('\n');
  const [city = '', rest = ''] = cityLine.split(', ');
  const [state = '', postcode = ''] = rest.split(' ');
  return { ...v, billing: { line1, city, state, postcode } };
}

export const purchasesMock: PurchasesMock = {
  dimensions: () => latency(NO_DIMS),
  vendors: () => latency(vendors.filter((v) => v.active)),
  allVendors: () => latency([...vendors].sort((a, b) => a.displayName.localeCompare(b.displayName))),
  vendor: (id) => {
    const v = vendors.find((x) => x.id === id);
    return v ? latency(vendorDetailFor(v)) : Promise.reject(new Error('Vendor not found'));
  },
  saveVendor: (id, input) => {
    const vid = id ?? `v${++seq}`;
    const existing = vendors.find((x) => x.id === vid);
    const a = input.billing;
    const cityLine = [a.city, [a.state, a.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const base: Vendor = {
      id: vid,
      displayName: input.displayName.trim(),
      company: input.company || undefined,
      email: input.email || undefined,
      phone: input.phone || undefined,
      mailingAddress: [input.displayName.trim(), a.line1, a.line2, cityLine].filter(Boolean).join('\n'),
      openBalance: existing?.openBalance ?? input.openingBalance ?? 0,
      active: existing?.active ?? true,
      currency: existing?.currency ?? input.currency,
    };
    vendors = existing ? vendors.map((x) => (x.id === vid ? base : x)) : [...vendors, base];
    vendorDetails.set(vid, {
      ...base,
      salutation: input.salutation || undefined,
      firstName: input.firstName || undefined,
      lastName: input.lastName || undefined,
      mobile: input.mobile || undefined,
      website: input.website || undefined,
      note: input.note || undefined,
      accountNo: input.accountNo || undefined,
      billing: { ...input.billing },
    });
    return latency({ id: vid });
  },
  setVendorActive: (id, active) => {
    vendors = vendors.map((x) => (x.id === id ? { ...x, active } : x));
    return latency(undefined);
  },
  billPayments: () => latency(billPayments),
  quickAddVendor: (name) => {
    const vendor: Vendor = {
      id: `v${++seq}`,
      displayName: name.trim(),
      mailingAddress: name.trim(),
      openBalance: 0,
      active: true,
      currency: 'USD',
    };
    vendors = [...vendors, vendor];
    return latency(vendor);
  },
  purchaseProducts: () => latency(PURCHASE_PRODUCTS),
  accounts: () => latency(accounts),
  accountTypes: () => latency(ACCOUNT_TYPES),
  detailTypes: () => latency(DETAIL_TYPES),
  saveAccount: (id, input) => {
    if (accounts.some((a) => a.name.toLowerCase() === input.name.trim().toLowerCase() && a.id !== id))
      return Promise.reject(new Error('Another account already uses this name.'));
    const aid = id ?? `acc${++seq}`;
    const existing = accounts.find((a) => a.id === id);
    const info = ACCOUNT_TYPES.find((t) => t.key === input.accountType);
    const next: Account = {
      id: aid,
      name: input.name.trim(),
      code: input.code.trim(),
      accountType: existing?.accountType ?? input.accountType,
      detailType: input.detailType,
      parentId: input.parentId,
      description: input.description.trim(),
      active: existing?.active ?? true,
      balance: existing?.balance ?? (info?.balanceSheet ? 0 : null),
      balanceSheet: info?.balanceSheet ?? false,
      system: existing?.system ?? false,
    };
    accounts = existing ? accounts.map((a) => (a.id === aid ? next : a)) : [...accounts, next];
    return latency({ id: aid });
  },
  setAccountActive: (id, active) => {
    accounts = accounts.map((a) => (a.id === id ? { ...a, active } : a));
    return latency(undefined);
  },
  expenses: () => latency(expenses.map(expenseSummary)),
  expense: (id) => {
    const e = expenses.find((x) => x.id === id);
    return e ? latency(e) : Promise.reject(new Error('Expense not found'));
  },
  saveExpense: async (id, input) => {
    const eid = id ?? `exp${++seq}`;
    // M7-3c: received purchase order lines are appended, as the engine does.
    if (input.purchaseOrderLines?.length) {
      const added = receiveMockPoLines(
        'expense',
        eid,
        input.refNo,
        input.paymentDate,
        input.payeeId,
        input.purchaseOrderLines,
      );
      input = { ...input, lines: [...input.lines, ...added.categoryLines], purchaseOrderLines: undefined };
    }
    const old = expenses.find((e) => e.id === eid);
    if (old) adjustBalance(old.paymentAccountId, -spendEffect(old.paymentAccountId, old.total));
    const total = input.lines.reduce((s, l) => s + l.amount, 0);
    const detail: ExpenseDetail = {
      id: eid,
      paymentDate: input.paymentDate,
      refNo: input.refNo,
      payeeId: input.payeeId,
      payeeName: contactName(input.payeeId),
      paymentAccountId: input.paymentAccountId,
      paymentAccountName: accountName(input.paymentAccountId),
      category: input.lines.length > 1 ? '-Split-' : accountName(input.lines[0]?.accountId ?? ''),
      total,
      memo: input.memo,
      locationId: input.locationId,
      lines: input.lines,
    };
    adjustBalance(input.paymentAccountId, spendEffect(input.paymentAccountId, total));
    expenses = old ? expenses.map((e) => (e.id === eid ? detail : e)) : [detail, ...expenses];
    syncMockCharges('expense', eid, input.paymentDate, input.refNo, input.lines);
    return latency({ id: eid });
  },
  bills: () => latency(bills.map(billSummary)),
  bill: (id) => {
    const b = bills.find((x) => x.id === id);
    return b ? latency(b) : Promise.reject(new Error('Bill not found'));
  },
  saveBill: async (id, input) => {
    const bid = id ?? `bill${++seq}`;
    const old = bills.find((b) => b.id === bid);
    // M7-3c: received purchase order lines are appended, as the engine does.
    const received = input.purchaseOrderLines?.length
      ? receiveMockPoLines(
          'bill',
          bid,
          input.billNo,
          input.billDate,
          input.vendorId,
          input.purchaseOrderLines,
        )
      : { categoryLines: [], itemLines: [] };
    input = { ...input, categoryLines: [...input.categoryLines, ...received.categoryLines] };
    const itemLines = [
      ...input.itemLines.map((l) => ({
        ...l,
        amount: lineAmount(l.qty, Number((l.rate * 100).toFixed(6))),
      })),
      ...received.itemLines,
    ];
    const total =
      input.categoryLines.reduce((s, l) => s + l.amount, 0) + itemLines.reduce((s, l) => s + l.amount, 0);
    const paid = old?.paid ?? 0;
    const detail: BillDetail = {
      id: bid,
      billNo: input.billNo,
      vendorId: input.vendorId,
      vendorName: contactName(input.vendorId),
      billDate: input.billDate,
      dueDate: input.dueDate,
      total,
      balance: total - paid,
      paid,
      open: true,
      memo: input.memo,
      locationId: input.locationId,
      categoryLines: input.categoryLines,
      itemLines,
    };
    bills = old ? bills.map((b) => (b.id === bid ? detail : b)) : [detail, ...bills];
    syncMockCharges('bill', bid, input.billDate, input.billNo, [...input.categoryLines, ...itemLines]);
    adjustBalance('ap', total - (old?.total ?? 0));
    recomputeVendors();
    return latency({ id: bid, billNo: input.billNo });
  },
  openBills: () => latency(bills.filter((b) => b.open && b.balance > 0).map(billSummary)),
  payBills: (input) => {
    // P4d: vendor credits settle part of the bills first (no money moves; A/P drops by the credit).
    for (const c of input.vendorCredits ?? [])
      for (const e of c.entries) {
        bills = bills.map((b) => (b.id === e.billId ? { ...b, balance: b.balance - e.amount } : b));
        adjustBalance('ap', -e.amount);
      }
    consumeMockVendorCredits(
      (input.vendorCredits ?? []).map((c) => ({
        vendorCreditId: c.vendorCreditId,
        amount: c.entries.reduce((s, e) => s + e.amount, 0),
      })),
    );
    const paid = groupByVendor(input.payments.filter((l) => l.amount > 0)).map((g) => {
      for (const l of g.lines)
        bills = bills.map((b) =>
          b.id === l.billId ? { ...b, balance: b.balance - l.amount, paid: b.paid + l.amount } : b,
        );
      adjustBalance(input.paymentAccountId, -g.amount);
      adjustBalance('ap', -g.amount);
      const paymentId = `bp${++seq}`;
      billPayments = [
        {
          id: paymentId,
          paymentNo: '',
          vendorId: g.vendorId,
          vendorName: contactName(g.vendorId),
          paymentDate: input.paymentDate,
          paymentAccountName: accountName(input.paymentAccountId),
          amount: g.amount,
        },
        ...billPayments,
      ];
      return { vendorId: g.vendorId, paymentId, amount: g.amount };
    });
    recomputeVendors();
    return latency({ paid, failed: null });
  },
};
