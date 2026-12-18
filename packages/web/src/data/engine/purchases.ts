/**
 * Engine vendors, expenses (`/api/expenses`), bills (`/api/bills`) and bill payments (`/api/bill-payments`).
 * Bodies follow the server DTOs field by field (the ValidationPipe whitelist drops anything misnamed):
 * `CommandExpenseDto`, `CommandBillDto` + `BillEntryDto`, `CommandBillPaymentDTO`.
 */
import { groupByVendor } from '@/features/bills/pay-bills';
import { attachmentsBody, mapAttachments, type RawAttachment } from '../attachment-wire';
import { bool, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  BillableTags,
  BillDetail,
  BillInput,
  BillSummary,
  Dimensions,
  ExpenseDetail,
  ExpenseInput,
  ExpenseSummary,
  PayBillsInput,
  PayBillsResult,
  PurchaseProduct,
  Vendor,
} from '../types';
import { LIST_LIMIT } from '../types';
import { dimensions, tagsFrom, trackingFor, type RawTag } from './dimensions';
import { docFxFields, storedRateText } from '@/features/currencies/doc-fx';
import { baseCurrency } from './catalog';
import { request } from './http';
import { allPages } from './paging';
import { receiptBody } from './purchase-orders';

// --- Vendors -----------------------------------------------------------------------------------------------------

export interface RawVendor {
  id: number;
  displayName: string;
  companyName?: string | null;
  email?: string | null;
  workPhone?: string | null;
  personalPhone?: string | null;
  billingAddress1?: string | null;
  billingAddress2?: string | null;
  billingAddressCity?: string | null;
  billingAddressState?: string | null;
  billingAddressPostcode?: string | null;
  balance?: number | null;
  closingBalance?: number | null;
  active?: boolean | number;
  currencyCode?: string | null;
}

/** `home`: the company's home currency, used when the engine gives the vendor no currency code. */
export function mapVendor(v: RawVendor, home = ''): Vendor {
  const cityLine = [
    str(v.billingAddressCity),
    [str(v.billingAddressState), str(v.billingAddressPostcode)].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');
  return {
    id: String(v.id),
    displayName: v.displayName,
    company: str(v.companyName),
    email: str(v.email),
    phone: str(v.workPhone) ?? str(v.personalPhone),
    mailingAddress: [v.displayName, str(v.billingAddress1), str(v.billingAddress2), cityLine]
      .filter(Boolean)
      .join('\n'),
    openBalance: toCents(v.balance ?? v.closingBalance),
    active: v.active === undefined || bool(v.active),
    currency: v.currencyCode || home,
  };
}

export async function listVendors(): Promise<Vendor[]> {
  const [res, home] = await Promise.all([
    request<{ data: RawVendor[] }>('GET', '/api/vendors', { query: { page: 1, page_size: LIST_LIMIT } }),
    baseCurrency().catch(() => ''),
  ]);
  return (res.data ?? []).map((v) => mapVendor(v, home));
}

/** "+ Add new" in the vendor/payee picker: a vendor with just a display name. */
export async function quickAddVendor(displayName: string): Promise<Vendor> {
  const [raw, home] = await Promise.all([
    request<RawVendor>('POST', '/api/vendors', { body: { displayName: displayName.trim() } }),
    baseCurrency().catch(() => ''),
  ]);
  return mapVendor(raw, home);
}

interface RawItem {
  id: number;
  name: string;
  code?: string | null;
  purchasable?: boolean | number;
  active?: boolean | number;
  costPrice?: number | null;
  purchaseDescription?: string | null;
}

export async function listPurchaseProducts(): Promise<PurchaseProduct[]> {
  const res = await request<{ data: RawItem[] }>('GET', '/api/items', {
    query: { page: 1, page_size: LIST_LIMIT },
  });
  return (res.data ?? [])
    .filter((i) => bool(i.purchasable) && (i.active === undefined || bool(i.active)))
    .map((i) => ({
      id: String(i.id),
      name: i.name,
      sku: str(i.code) ?? '',
      description: str(i.purchaseDescription) ?? '',
      cost: toCents(i.costPrice),
    }));
}

// --- Expenses ----------------------------------------------------------------------------------------------------

interface RawExpenseCategory {
  id?: number;
  index?: number;
  expenseAccountId: number;
  amount: number;
  description?: string | null;
  expenseAccount?: { name?: string } | null;
  trackingCategories?: RawTag[] | null;
  billable?: boolean | number | null;
  billableCustomerId?: number | null;
}

/** M7-3b billable fields of a raw line; nothing when the engine doesn't send them (module not installed). */
function billableFrom(r: { billable?: boolean | number | null; billableCustomerId?: number | null }) {
  if (r.billable === undefined || r.billable === null) return {};
  return {
    billable: bool(r.billable),
    billableCustomerId: r.billableCustomerId ? String(r.billableCustomerId) : null,
  };
}

/** M7-3b billable fields for a request line; omitted unless the form sent them (billable setting on). */
function billableBody(l: BillableTags) {
  if (l.billable === undefined) return {};
  return {
    billable: l.billable,
    billableCustomerId: l.billable && l.billableCustomerId ? Number(l.billableCustomerId) : null,
  };
}

/** M7-3c: a raw line's engine id as the line's `entryId`. */
const entryRefFrom = (r: { id?: number | null }) => (r.id ? { entryId: String(r.id) } : {});

/**
 * M7-3c: request line ids. Only on edit (`editing`), and each id once (a pasted duplicate becomes a new line), so the
 * engine keeps those lines and the purchase order receipts on them follow the right line.
 */
function entryIds(editing: boolean) {
  const seen = new Set<string>();
  return (l: { entryId?: string }) => {
    if (!editing || !l.entryId || seen.has(l.entryId)) return {};
    seen.add(l.entryId);
    return { id: Number(l.entryId) };
  };
}

export interface RawExpense {
  id: number;
  attachments?: RawAttachment[] | null;
  paymentDate: string;
  referenceNo?: string | null;
  payeeId?: number | null;
  paymentAccountId: number;
  paymentAccount?: { name?: string } | null;
  description?: string | null;
  totalAmount?: number | null;
  categories?: RawExpenseCategory[];
}

const sortByIndex = <T extends { index?: number }>(rows: T[] = []) =>
  [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

export function mapExpenseSummary(r: RawExpense, payeeNames: Map<string, string>): ExpenseSummary {
  const cats = sortByIndex(r.categories);
  const payeeId = r.payeeId ? String(r.payeeId) : '';
  return {
    id: String(r.id),
    paymentDate: r.paymentDate.slice(0, 10),
    refNo: str(r.referenceNo) ?? '',
    payeeId,
    payeeName: payeeNames.get(payeeId) ?? '',
    paymentAccountId: String(r.paymentAccountId),
    paymentAccountName: r.paymentAccount?.name ?? '',
    category: cats.length > 1 ? '-Split-' : (cats[0]?.expenseAccount?.name ?? ''),
    total: toCents(r.totalAmount ?? cats.reduce((s, c) => s + Number(c.amount), 0)),
  };
}

export function mapExpenseDetail(
  r: RawExpense,
  dims: Dimensions,
  payeeNames: Map<string, string>,
): ExpenseDetail {
  const cats = sortByIndex(r.categories);
  const tags = cats.map((c) => tagsFrom(dims, c.trackingCategories));
  return {
    ...mapExpenseSummary(r, payeeNames),
    memo: str(r.description) ?? '',
    locationId: tags.find((t) => t.locationId)?.locationId ?? null,
    lines: cats.map((c, i) => ({
      ...entryRefFrom(c),
      accountId: String(c.expenseAccountId),
      description: c.description ?? '',
      amount: toCents(c.amount),
      classId: tags[i]!.classId,
      ...billableFrom(c),
    })),
    attachments: mapAttachments(r.attachments),
  };
}

/**
 * Body for POST/PUT /api/expenses. `publish: true`: a saved QBO expense posts at once. `editing`: send each line's
 * entry id (PUT only).
 */
export function expenseBody(input: ExpenseInput, dims: Dimensions, editing = false): Record<string, unknown> {
  const idOf = entryIds(editing);
  return {
    paymentDate: input.paymentDate,
    paymentAccountId: Number(input.paymentAccountId),
    ...(input.payeeId ? { payeeId: Number(input.payeeId) } : {}),
    // Sent even when blank so an edit can clear them.
    referenceNo: input.refNo.trim(),
    description: input.memo.trim(),
    publish: true,
    categories: input.lines.map((l, i) => {
      const trackingCategories = trackingFor(dims, l.classId, input.locationId);
      return {
        ...idOf(l),
        index: i + 1,
        expenseAccountId: Number(l.accountId),
        amount: centsToNumber(l.amount),
        description: l.description || undefined,
        ...(trackingCategories ? { trackingCategories } : {}),
        ...billableBody(l),
      };
    }),
    ...attachmentsBody(input.attachments),
  };
}

async function payeeNames(): Promise<Map<string, string>> {
  const [vendors, customers] = await Promise.all([
    request<{ data: { id: number; displayName: string }[] }>('GET', '/api/vendors', {
      query: { page: 1, page_size: LIST_LIMIT },
    }),
    request<{ data: { id: number; displayName: string }[] }>('GET', '/api/customers', {
      query: { page: 1, page_size: LIST_LIMIT },
    }),
  ]);
  return new Map(
    [...(customers.data ?? []), ...(vendors.data ?? [])].map((c) => [String(c.id), c.displayName]),
  );
}

export async function listExpenses(): Promise<ExpenseSummary[]> {
  const [res, names] = await Promise.all([
    request<{ data: RawExpense[] }>('GET', '/api/expenses', {
      query: { page: 1, page_size: LIST_LIMIT, column_sort_by: 'payment_date', sort_order: 'desc' },
    }),
    payeeNames(),
  ]);
  return (res.data ?? []).map((r) => mapExpenseSummary(r, names));
}

export async function getExpense(id: string): Promise<ExpenseDetail> {
  const [raw, dims, names] = await Promise.all([
    request<RawExpense>('GET', '/api/expenses/{id}', { path: { id } }),
    dimensions(),
    payeeNames(),
  ]);
  return mapExpenseDetail(raw, dims, names);
}

export async function saveExpense(id: string | null, input: ExpenseInput): Promise<{ id: string }> {
  const body = expenseBody(input, await dimensions(), Boolean(id));
  // M7-3c: receiving purchase order lines goes through the Evenbooks wrapper, which appends them.
  if (input.purchaseOrderLines?.length) {
    const poBody = { ...body, purchaseOrderLines: receiptBody(input.purchaseOrderLines) };
    const r = id
      ? await request<{ id: number }>('PUT', '/api/ob/expenses/{id}', { path: { id }, body: poBody })
      : await request<{ id: number }>('POST', '/api/ob/expenses', { body: poBody });
    return { id: String(r.id ?? id) };
  }
  const saved = id
    ? await request<RawExpense>('PUT', '/api/expenses/{id}', { path: { id }, body })
    : await request<RawExpense>('POST', '/api/expenses', { body });
  return { id: String(saved.id ?? id) };
}

// --- Bills -------------------------------------------------------------------------------------------------------

interface RawBillEntry {
  id?: number;
  index?: number;
  itemId?: number | null;
  costAccountId?: number | null;
  description?: string | null;
  quantity: number;
  rate: number;
  amount?: number | null;
  trackingCategories?: RawTag[] | null;
  billable?: boolean | number | null;
  billableCustomerId?: number | null;
}

export interface RawBill {
  id: number;
  attachments?: RawAttachment[] | null;
  billNumber?: string | null;
  vendorId: number;
  vendor?: { displayName?: string } | null;
  billDate: string;
  dueDate?: string | null;
  note?: string | null;
  total?: number | null;
  amount?: number | null;
  dueAmount?: number | null;
  paymentAmount?: number | null;
  isOpen?: boolean | number;
  openedAt?: string | null;
  exchangeRate?: number | string | null;
  /** The bill's own currency (the vendor's when it was saved). */
  currencyCode?: string | null;
  entries?: RawBillEntry[];
}

export function mapBillSummary(r: RawBill): BillSummary {
  const total = toCents(r.total ?? r.amount);
  return {
    id: String(r.id),
    billNo: str(r.billNumber) ?? '',
    vendorId: String(r.vendorId),
    vendorName: r.vendor?.displayName ?? '',
    billDate: r.billDate,
    dueDate: r.dueDate ?? r.billDate,
    total,
    balance: r.dueAmount === null || r.dueAmount === undefined ? total : toCents(r.dueAmount),
    paid: toCents(r.paymentAmount),
    open: r.isOpen === undefined ? Boolean(r.openedAt) : bool(r.isOpen),
    ...docFxFields(r),
  };
}

export function mapBillDetail(r: RawBill, dims: Dimensions): BillDetail {
  const entries = sortByIndex(r.entries);
  const tagged = entries.map((e) => ({ e, t: tagsFrom(dims, e.trackingCategories) }));
  return {
    ...mapBillSummary(r),
    memo: str(r.note) ?? '',
    locationId: tagged.find((x) => x.t.locationId)?.t.locationId ?? null,
    // Description-only lines with a cost account are QBO "Category details"; lines with an item are "Item details".
    categoryLines: tagged
      .filter(({ e }) => !e.itemId)
      .map(({ e, t }) => ({
        ...entryRefFrom(e),
        accountId: e.costAccountId ? String(e.costAccountId) : '',
        description: e.description ?? '',
        amount: toCents(e.amount ?? Number(e.quantity) * Number(e.rate)),
        classId: t.classId,
        ...billableFrom(e),
      })),
    itemLines: tagged
      .filter(({ e }) => e.itemId)
      .map(({ e, t }) => ({
        ...entryRefFrom(e),
        productId: String(e.itemId),
        description: e.description ?? '',
        qty: Number(e.quantity),
        rate: Number(e.rate),
        amount: toCents(e.amount ?? Number(e.quantity) * Number(e.rate)),
        classId: t.classId,
        ...billableFrom(e),
      })),
    attachments: mapAttachments(r.attachments),
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

/**
 * Body for POST/PUT /api/bills. Category lines become `{costAccountId, quantity: 1, rate: amount}` (the engine's
 * description-only lines); item lines send `itemId`, `quantity`, `rate`. `open: true`: a saved bill posts to A/P.
 * `billNumber` is always sent: without it the engine's uniqueness check fails with a 500. `editing`: send each line's
 * entry id (PUT only).
 */
export function billBody(input: BillInput, dims: Dimensions, editing = false): Record<string, unknown> {
  const idOf = entryIds(editing);
  const tag = (classId: string | null) => {
    const trackingCategories = trackingFor(dims, classId, input.locationId);
    return trackingCategories ? { trackingCategories } : {};
  };
  const entries = [
    ...input.categoryLines.map((l) => ({
      ...idOf(l),
      costAccountId: Number(l.accountId),
      description: l.description || undefined,
      quantity: 1,
      rate: centsToNumber(l.amount),
      ...tag(l.classId),
      ...billableBody(l),
    })),
    ...input.itemLines.map((l) => ({
      ...idOf(l),
      itemId: Number(l.productId),
      description: l.description || undefined,
      quantity: l.qty,
      rate: l.rate,
      ...tag(l.classId),
      ...billableBody(l),
    })),
  ].map((e, i) => ({ index: i + 1, ...e }));
  return {
    vendorId: Number(input.vendorId),
    billDate: input.billDate,
    dueDate: input.dueDate,
    billNumber: input.billNo.trim(),
    note: input.memo.trim(),
    open: true,
    entries,
    ...attachmentsBody(input.attachments),
    // M8-FX slice 3: only a foreign bill carries a rate (decimal string; the FX request check converts it).
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

/** Bill rows, newest first: the first `LIST_LIMIT`, or every bill with `all` (for figures that must count them all). */
export async function fetchBillRows(all = false): Promise<RawBill[]> {
  if (all) {
    const query = { column_sort_by: 'bill_date', sort_order: 'desc' };
    return (await allPages<RawBill>('/api/bills', query)).rows;
  }
  const res = await request<{ data: RawBill[] }>('GET', '/api/bills', {
    query: { page: 1, page_size: LIST_LIMIT, column_sort_by: 'bill_date', sort_order: 'desc' },
  });
  return res.data ?? [];
}

export async function listBills(opts: { all?: boolean } = {}): Promise<BillSummary[]> {
  return (await fetchBillRows(opts.all)).map(mapBillSummary);
}

export async function getBill(id: string): Promise<BillDetail> {
  const [raw, dims] = await Promise.all([
    request<RawBill>('GET', '/api/bills/{id}', { path: { id } }),
    dimensions(),
  ]);
  return mapBillDetail(raw, dims);
}

export async function saveBill(id: string | null, input: BillInput): Promise<{ id: string; billNo: string }> {
  const body = billBody(input, await dimensions(), Boolean(id));
  // M7-3c: receiving purchase order lines goes through the Evenbooks wrapper, which appends them.
  if (input.purchaseOrderLines?.length) {
    const poBody = { ...body, purchaseOrderLines: receiptBody(input.purchaseOrderLines) };
    const r = id
      ? await request<{ id: number }>('PUT', '/api/ob/bills/{id}', { path: { id }, body: poBody })
      : await request<{ id: number }>('POST', '/api/ob/bills', { body: poBody });
    return { id: String(r.id ?? id), billNo: input.billNo };
  }
  const saved = id
    ? await request<RawBill>('PUT', '/api/bills/{id}', { path: { id }, body })
    : await request<RawBill>('POST', '/api/bills', { body });
  return { id: String(saved.id ?? id), billNo: saved.billNumber ?? input.billNo };
}

/**
 * Open bills for Pay bills. `GET /api/bills/due` is shadowed by `GET /api/bills/:id` upstream, so the full list is
 * filtered here: open (posted) bills with a balance.
 */
export async function listOpenBills(): Promise<BillSummary[]> {
  return (await listBills()).filter((b) => b.open && b.balance > 0);
}

// --- Bill payments -----------------------------------------------------------------------------------------------

/** Body for POST /api/bill-payments: one vendor; `amount` = the sum of the entries (nothing left as credit). */
export function billPaymentBody(
  input: { paymentAccountId: string; paymentDate: string },
  vendorId: string,
  lines: { billId: string; amount: number; exchangeRate?: string }[],
): Record<string, unknown> {
  // M8-FX: a foreign vendor's payment carries its rate as the decimal string; `ob/pay-bills` runs the engine's FX
  // request check on each payment, which turns it into a number before the `@IsNumber` DTO. Home: no key.
  const rate = lines.find((l) => l.exchangeRate)?.exchangeRate;
  return {
    vendorId: Number(vendorId),
    paymentAccountId: Number(input.paymentAccountId),
    paymentDate: input.paymentDate,
    amount: centsToNumber(lines.reduce((s, l) => s + l.amount, 0)),
    entries: lines.map((l) => ({ billId: Number(l.billId), paymentAmount: centsToNumber(l.amount) })),
    ...(rate ? { exchangeRate: rate } : {}),
  };
}

/**
 * Pay bills through `POST /api/ob/pay-bills` (P4b D5): the vendor credits and one bill payment per vendor in one
 * engine transaction, so it all saves or nothing does (a failure throws). A vendor settled by credit alone gets no
 * payment. The Save click's `Idempotency-Key` makes a retry return the first result.
 */
export function payBillsBody(input: PayBillsInput): Record<string, unknown> {
  return {
    payments: groupByVendor(input.payments.filter((l) => l.amount > 0)).map((g) =>
      billPaymentBody(input, g.vendorId, g.lines),
    ),
    vendorCredits: (input.vendorCredits ?? [])
      .map((c) => ({
        vendorCreditId: Number(c.vendorCreditId),
        entries: c.entries
          .filter((e) => e.amount > 0)
          .map((e) => ({ billId: Number(e.billId), amount: centsToNumber(e.amount) })),
      }))
      .filter((c) => c.entries.length > 0),
  };
}

export async function payBills(input: PayBillsInput): Promise<PayBillsResult> {
  const groups = groupByVendor(input.payments.filter((l) => l.amount > 0));
  const saved = await request<{ billPaymentIds?: (number | string)[] }>('POST', '/api/ob/pay-bills', {
    body: payBillsBody(input),
    ...(input.idempotencyKey ? { headers: { 'Idempotency-Key': input.idempotencyKey } } : {}),
  });
  const ids = saved.billPaymentIds ?? [];
  return {
    paid: groups.map((g, i) => ({
      vendorId: g.vendorId,
      paymentId: ids[i] === undefined ? '' : String(ids[i]),
      amount: g.amount,
    })),
    failed: null,
  };
}
