/**
 * M8-FX slice 4: realized and unrealized exchange gain/loss and month-end revaluation (design/m8-fx-multi-currency.md,
 * "Slice 1b" for the engine shapes, "Slice 4 web" for the screens). Pure: wire shapes (camelised) → screen models,
 * request bodies and queries.
 *
 * Money arrives as decimal strings or numbers in home currency and becomes integer cents (`toCents`). Rates arrive as
 * DECIMAL(19,9) text ("1.100000000") and are kept as canonical decimal strings ("1.1"), never floats. A gain is
 * positive, a loss negative (the engine's sign).
 */
import { toCents } from '@/lib/api/normalize';
import { canonicalRate } from '@/lib/fx';
import type { Cents } from '@/lib/money';
import { parseRate } from '@/features/currencies/fx-model';

// --- Wire shapes (after `camelize`) ------------------------------------------------------------------------

type Num = number | string | null | undefined;

export interface RawRateEntry {
  currencyCode: string;
  rate: Num;
}

export interface RawRealized {
  fromDate?: string | null;
  toDate?: string | null;
  currencyCode?: string | null;
  total?: Num;
  byType?: { transactionType: string; gainLoss: Num }[] | null;
  transactions?:
    | {
        date: string;
        transactionType: string;
        transactionId: number | string;
        transactionNumber?: string | null;
        gainLoss: Num;
      }[]
    | null;
}

export interface RawUnrealizedItem {
  kind: string;
  id: number | string;
  number?: string | null;
  contactId?: number | string | null;
  accountId?: number | string | null;
  currencyCode: string;
  foreignOpen: Num;
  bookedHome: Num;
  rate: Num;
  revaluedHome: Num;
  gainLoss: Num;
}

export interface RawNotRevalued {
  kind: string;
  id: number | string;
  number?: string | null;
  accountId?: number | string | null;
  currencyCode?: string | null;
  reason?: string | null;
}

export interface RawUnrealized {
  asOfDate?: string | null;
  currencyCode?: string | null;
  rates?: RawRateEntry[] | null;
  items?: RawUnrealizedItem[] | null;
  notRevalued?: RawNotRevalued[] | null;
  total?: Num;
  posted?: { id: number | string; gainLoss: Num } | null;
}

export interface RawRevaluation {
  id: number | string;
  date: string;
  reversalDate?: string | null;
  status?: 'posted' | 'voided' | string | null;
  gainLoss?: Num;
  rates?: RawRateEntry[] | null;
  lines?: RawUnrealizedItem[] | null;
  voidedAt?: string | null;
  notRevalued?: RawNotRevalued[] | null;
}

// --- Screen models -------------------------------------------------------------------------------------------

export interface RateEntry {
  currency: string;
  /** Canonical decimal text ("1.1"). */
  rate: string;
}

export interface RealizedLine {
  date: string;
  type: string;
  /** The engine's transaction type (for the link). */
  transactionType: string;
  transactionId: string;
  number: string;
  gainLoss: Cents;
}

export interface RealizedReport {
  from: string;
  to: string;
  home: string;
  total: Cents;
  byType: { type: string; transactionType: string; gainLoss: Cents }[];
  lines: RealizedLine[];
}

export interface UnrealizedItem {
  key: string;
  kind: string;
  /** "Invoice", "Bill", "Bank account"… */
  kindLabel: string;
  id: string;
  number: string;
  contactId: string | null;
  accountId: string | null;
  currency: string;
  /** Foreign open balance, in `currency` cents. */
  foreignOpen: Cents;
  bookedHome: Cents;
  rate: string;
  revaluedHome: Cents;
  gainLoss: Cents;
}

export interface NotRevalued {
  key: string;
  kindLabel: string;
  number: string;
  accountId: string | null;
  currency: string;
  reason: string;
}

export interface UnrealizedReport {
  asOf: string;
  home: string;
  rates: RateEntry[];
  items: UnrealizedItem[];
  notRevalued: NotRevalued[];
  total: Cents;
  /** The run already posted for this date, if any. */
  posted: { id: string; gainLoss: Cents } | null;
}

export interface Revaluation {
  id: string;
  date: string;
  reversalDate: string;
  status: 'posted' | 'voided';
  gainLoss: Cents;
  rates: RateEntry[];
  lineCount: number;
  voidedAt: string | null;
  notRevalued: NotRevalued[];
}

// --- Mapping ---------------------------------------------------------------------------------------------------

const day = (d: unknown) => String(d ?? '').slice(0, 10);

/** The engine's transaction / item kinds in our words. Unknown kinds are split into words. */
const KIND_LABEL: Record<string, string> = {
  SaleInvoice: 'Invoice',
  invoice: 'Invoice',
  Bill: 'Bill',
  bill: 'Bill',
  CreditNote: 'Credit memo',
  credit_note: 'Credit memo',
  creditNote: 'Credit memo',
  VendorCredit: 'Vendor credit',
  vendor_credit: 'Vendor credit',
  vendorCredit: 'Vendor credit',
  PaymentReceive: 'Payment',
  PaymentReceived: 'Payment',
  BillPayment: 'Bill payment',
  ManualJournal: 'Journal entry',
  Expense: 'Expense',
  CashflowTransaction: 'Bank transaction',
  account: 'Bank or card account',
  bank: 'Bank or card account',
  ObFxRevaluation: 'Revaluation',
  ObFxRevaluationReversal: 'Revaluation reversal',
};

export function kindLabel(kind: string): string {
  if (KIND_LABEL[kind]) return KIND_LABEL[kind]!;
  const words = kind
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Other';
}

/** A rate list from the wire (`[{ currency_code, rate }]`, 9 decimals) → canonical text, sorted by code. */
export function mapRates(raw: RawRateEntry[] | null | undefined): RateEntry[] {
  return (Array.isArray(raw) ? raw : [])
    .map((r) => ({ currency: String(r.currencyCode ?? '').toUpperCase(), rate: canonicalRate(r.rate) ?? '' }))
    .filter((r) => r.currency && r.rate)
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

export function mapRealized(raw: RawRealized): RealizedReport {
  return {
    from: day(raw.fromDate),
    to: day(raw.toDate),
    home: raw.currencyCode ?? '',
    total: toCents(raw.total),
    byType: (raw.byType ?? []).map((t) => ({
      type: kindLabel(t.transactionType),
      transactionType: t.transactionType,
      gainLoss: toCents(t.gainLoss),
    })),
    lines: (raw.transactions ?? []).map((t) => ({
      date: day(t.date),
      type: kindLabel(t.transactionType),
      transactionType: t.transactionType,
      transactionId: String(t.transactionId),
      number: t.transactionNumber ?? '',
      gainLoss: toCents(t.gainLoss),
    })),
  };
}

const idOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

export function mapItem(r: RawUnrealizedItem): UnrealizedItem {
  return {
    key: `${r.kind}:${r.id}`,
    kind: r.kind,
    kindLabel: kindLabel(r.kind),
    id: String(r.id),
    number: r.number ?? '',
    contactId: idOrNull(r.contactId),
    accountId: idOrNull(r.accountId),
    currency: String(r.currencyCode ?? '').toUpperCase(),
    foreignOpen: toCents(r.foreignOpen),
    bookedHome: toCents(r.bookedHome),
    rate: canonicalRate(r.rate) ?? '',
    revaluedHome: toCents(r.revaluedHome),
    gainLoss: toCents(r.gainLoss),
  };
}

export function mapNotRevalued(r: RawNotRevalued): NotRevalued {
  return {
    key: `${r.kind}:${r.id}`,
    kindLabel: kindLabel(r.kind),
    number: r.number ?? '',
    accountId: idOrNull(r.accountId),
    currency: String(r.currencyCode ?? '').toUpperCase(),
    reason: r.reason ?? '',
  };
}

export function mapUnrealized(raw: RawUnrealized): UnrealizedReport {
  return {
    asOf: day(raw.asOfDate),
    home: raw.currencyCode ?? '',
    rates: mapRates(raw.rates),
    items: (raw.items ?? []).map(mapItem),
    notRevalued: (raw.notRevalued ?? []).map(mapNotRevalued),
    total: toCents(raw.total),
    posted: raw.posted ? { id: String(raw.posted.id), gainLoss: toCents(raw.posted.gainLoss) } : null,
  };
}

export function mapRevaluation(raw: RawRevaluation): Revaluation {
  return {
    id: String(raw.id),
    date: day(raw.date),
    reversalDate: day(raw.reversalDate),
    status: raw.status === 'voided' || raw.voidedAt ? 'voided' : 'posted',
    gainLoss: toCents(raw.gainLoss),
    rates: mapRates(raw.rates),
    lineCount: (raw.lines ?? []).length,
    voidedAt: raw.voidedAt ? day(raw.voidedAt) : null,
    notRevalued: (raw.notRevalued ?? []).map(mapNotRevalued),
  };
}

/** `GET /api/ob/fx/revaluations` answers `{ revaluations: [...] }` (or a bare list / `{ data }` on other builds). */
export function mapRevaluationList(raw: unknown): Revaluation[] {
  const o = raw as { revaluations?: RawRevaluation[]; data?: RawRevaluation[] } | RawRevaluation[] | null;
  const rows = Array.isArray(o) ? o : (o?.revaluations ?? o?.data ?? []);
  return rows.map(mapRevaluation).sort((a, b) => b.date.localeCompare(a.date) || Number(b.id) - Number(a.id));
}

// --- Requests --------------------------------------------------------------------------------------------------

/** Query of the realized report: snake_case keys (the engine accepts both). Blank dates use the engine's default. */
export function realizedQuery(from: string, to: string): Record<string, string | undefined> {
  return { from_date: from || undefined, to_date: to || undefined };
}

/**
 * Query of the unrealized report. Entered rates go in the engine's string form `EUR:1.25,GBP:0.85` (a nested
 * `rates[EUR]` key would come back through the camel-casing interceptor as `eUR`). None: the stored rates apply.
 */
export function unrealizedQuery(
  asOf: string,
  rates: readonly RateEntry[] = [],
): Record<string, string | undefined> {
  const entered = rates.filter((r) => r.rate);
  return {
    as_of_date: asOf || undefined,
    rates: entered.length ? entered.map((r) => `${r.currency.toUpperCase()}:${r.rate}`).join(',') : undefined,
  };
}

/**
 * Body of `POST /api/ob/fx/revaluations`: `{ date, rates: { EUR: "1.25" } }`. The engine's create DTO takes a map
 * keyed by currency code (only its responses use the `[{ currency_code, rate }]` list). Rates stay strings.
 */
export function revaluationBody(
  date: string,
  rates: readonly RateEntry[],
): { date: string; rates: Record<string, string> } {
  return {
    date,
    rates: Object.fromEntries(rates.map((r) => [r.currency.toUpperCase(), r.rate])),
  };
}

// --- Revalue now form ------------------------------------------------------------------------------------------

export interface RevalueForm {
  date: string;
  /** One editable rate text per currency (from the report's rates). */
  rates: { currency: string; text: string }[];
}

/** The dialog's starting values: the report's date and its rates (the stored rate on or before it). */
export function revalueFormFrom(report: Pick<UnrealizedReport, 'asOf' | 'rates'>): RevalueForm {
  return { date: report.asOf, rates: report.rates.map((r) => ({ currency: r.currency, text: r.rate })) };
}

/**
 * Checks the form: a date, and a valid rate (> 0, ≤ 9 decimals) for each currency whose rate is filled in. A blank
 * rate leaves that currency out of the request; at least one must remain. Errors keyed by currency, 'date' or
 * 'rates'.
 */
export function checkRevalueForm(
  form: RevalueForm,
): { ok: true; date: string; rates: RateEntry[] } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) errors.date = 'Choose the revaluation date.';
  const rates: RateEntry[] = [];
  for (const r of form.rates) {
    if (!r.text.trim()) continue;
    const parsed = parseRate(r.text);
    if ('error' in parsed) errors[r.currency] = parsed.error;
    else rates.push({ currency: r.currency, rate: parsed.rate });
  }
  if (!rates.length && !form.rates.some((r) => r.text.trim()))
    errors.rates = 'Enter a rate for at least one currency.';
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, date: form.date, rates };
}

/** Last day of the month before `today` (the usual month-end revaluation date). */
export function lastMonthEnd(today: string): string {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1, 0));
  return d.toISOString().slice(0, 10);
}

/** Where a realized-report line opens (only the types with a screen); null otherwise. */
export function realizedHref(transactionType: string, id: string): string | null {
  switch (transactionType) {
    case 'SaleInvoice':
      return `/invoices/${id}`;
    case 'PaymentReceive':
    case 'PaymentReceived':
      return `/payments/${id}`;
    case 'BillPayment':
      return `/bill-payments/${id}`;
    case 'Bill':
      return `/bills/${id}`;
    case 'CreditNote':
      return `/credit-memos/${id}`;
    case 'VendorCredit':
      return `/vendor-credits/${id}`;
    case 'ManualJournal':
      return `/journal-entries/${id}`;
    default:
      return null;
  }
}

/** Where an unrealized item opens. */
export function itemHref(item: Pick<UnrealizedItem, 'kind' | 'id' | 'accountId'>): string | null {
  switch (item.kind) {
    case 'invoice':
    case 'SaleInvoice':
      return `/invoices/${item.id}`;
    case 'bill':
    case 'Bill':
      return `/bills/${item.id}`;
    case 'credit_note':
    case 'creditNote':
    case 'CreditNote':
      return `/credit-memos/${item.id}`;
    case 'vendor_credit':
    case 'vendorCredit':
    case 'VendorCredit':
      return `/vendor-credits/${item.id}`;
    default:
      return item.accountId ? `/register/${item.accountId}` : null;
  }
}
