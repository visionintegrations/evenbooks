/**
 * Pure logic for the public invoice page and the customer portal (design/m7-portal-payments.md, M7b): wire shapes,
 * view-model mapping, the pay-amount rule and the statement date range rule.
 */
import { toCents } from '@/lib/api/normalize';
import { formatMoney, type Cents } from '@/lib/money';

export type PublicInvoiceStatus = 'open' | 'overdue' | 'paid' | 'voided';
export type PayMethod = 'card' | 'bank';

export interface PublicOrganization {
  name: string | null;
  logoUri: string | null;
  /** The engine sends either plain-text lines joined with "\n" or the address parts. */
  address: string | Record<string, string | null | undefined> | null;
}

export interface PublicInvoice {
  organization: PublicOrganization;
  invoice: {
    invoiceNo: string;
    invoiceDate: string;
    dueDate: string;
    customerName: string | null;
    currencyCode: string;
    lines: {
      description: string | null;
      itemName: string | null;
      quantity: number;
      rate: number;
      amount: number;
    }[];
    subtotal: number;
    discount: number | null;
    tax: number | null;
    total: number;
    amountPaid: number;
    balanceDue: number;
    status: PublicInvoiceStatus;
    customerMessage: string | null;
  };
  payment: {
    payable: boolean;
    reason: string | null;
    methods: PayMethod[];
    allowPartial: boolean;
    provider: { id: string; label: string } | null;
  };
}

export interface PaymentStatus {
  status: 'pending' | 'succeeded' | 'failed';
  amount: number;
  currencyCode: string;
}

export interface PortalInvoiceRow {
  id: number | string;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  total: number;
  balanceDue: number;
  status: PublicInvoiceStatus;
}

export interface PortalEstimateRow {
  id: number | string;
  estimateNumber: string;
  estimateDate: string;
  expirationDate: string;
  total: number;
  status: string;
  canRespond: boolean;
}

export interface PortalSummary {
  organization: PublicOrganization;
  customer: { name: string | null };
  currencyCode: string;
  openBalance: number;
  overdueBalance: number;
  openInvoices: PortalInvoiceRow[];
  paidInvoices: PortalInvoiceRow[];
  estimates: PortalEstimateRow[];
}

/** Money for a public page: the document's currency, with its symbol. */
export function publicMoney(value: number | string | null | undefined, currency = 'USD'): string {
  try {
    return formatMoney(toCents(value ?? 0), { symbol: true, currency: currency || 'USD' });
  } catch {
    // An unknown currency code: plain number plus the code.
    return `${formatMoney(toCents(value ?? 0))} ${currency}`;
  }
}

/** The organization address as plain-text lines joined with "\n", whichever shape the engine sent. */
export function formatOrgAddress(address: PublicOrganization['address']): string {
  if (!address) return '';
  if (typeof address === 'string')
    return address
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
  const a = address;
  const cityLine = [a.city, a.stateProvince ?? a.state, a.postalCode ?? a.postcode].filter(Boolean).join(' ');
  return [a.address1, a.address2, cityLine, a.country].filter(Boolean).join('\n');
}

export const METHOD_LABELS: Record<PayMethod, string> = { card: 'Card', bank: 'Bank transfer' };

export const STATUS_LABELS: Record<
  PublicInvoiceStatus,
  { label: string; tone: 'positive' | 'danger' | 'warning' | 'neutral' }
> = {
  open: { label: 'Open', tone: 'warning' },
  overdue: { label: 'Overdue', tone: 'danger' },
  paid: { label: 'Paid', tone: 'positive' },
  voided: { label: 'Voided', tone: 'neutral' },
};

/** Cents as the engine's decimal string ("200.00"). */
export const centsToDecimal = (cents: Cents): string =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/**
 * Checks the amount the customer typed. It must be a positive number with at most two decimals and no more than
 * the balance; when partial payments are off it must equal the balance. Returns the decimal string to send.
 */
export function validatePayAmount(
  text: string,
  balanceDue: number,
  allowPartial: boolean,
): { ok: true; amount: string } | { ok: false; error: string } {
  const balance = toCents(balanceDue);
  const t = text.trim().replace(/,/g, '');
  if (!/^\d{1,10}(\.\d{0,2})?$/.test(t)) {
    return { ok: false, error: 'Enter an amount like 125.50 (at most two decimals).' };
  }
  const cents = toCents(t);
  if (cents <= 0) return { ok: false, error: 'Enter an amount greater than zero.' };
  if (cents > balance) return { ok: false, error: 'The amount can’t be more than the balance due.' };
  if (!allowPartial && cents !== balance) return { ok: false, error: 'This invoice must be paid in full.' };
  return { ok: true, amount: centsToDecimal(cents) };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

const parseIso = (iso: string): Date | null => {
  if (!ISO.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 ? date : null;
};

const isoOf = (d: Date) => d.toISOString().slice(0, 10);

/** Adds months to an ISO date, clamping to the month's last day. */
export function addMonthsIso(iso: string, months: number): string {
  const d = parseIso(iso)!;
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return isoOf(target);
}

export const STATEMENT_MAX_MONTHS = 24;

/** The statement tab's default range: the last 3 months up to today. */
export function defaultStatementRange(today: string): { from: string; to: string } {
  return { from: addMonthsIso(today, -3), to: today };
}

/** Null when the range is fine, else what is wrong. */
export function statementRangeError(from: string, to: string): string | null {
  const f = parseIso(from);
  const t = parseIso(to);
  if (!f || !t) return 'Enter both dates.';
  if (f > t) return 'The start date must be on or before the end date.';
  if (addMonthsIso(from, STATEMENT_MAX_MONTHS) < to) return 'A statement can cover at most 24 months.';
  return null;
}

export interface PortalView {
  orgName: string;
  orgAddress: string;
  customerName: string;
  currency: string;
  openBalance: string;
  overdueBalance: string;
  hasOverdue: boolean;
  open: (PortalInvoiceRow & {
    totalText: string;
    balanceText: string;
    statusLabel: string;
    overdue: boolean;
  })[];
  paid: (PortalInvoiceRow & { totalText: string })[];
  estimates: (PortalEstimateRow & { totalText: string; statusLabel: string })[];
}

const ESTIMATE_STATUS: Record<string, string> = {
  pending: 'Pending',
  accepted: 'Accepted',
  rejected: 'Declined',
  closed: 'Closed',
  converted: 'Converted',
  expired: 'Expired',
};

/** Maps the portal response to what the page shows (labels and formatted money). */
export function portalView(p: PortalSummary): PortalView {
  const currency = p.currencyCode || 'USD';
  const m = (v: number) => publicMoney(v, currency);
  return {
    orgName: p.organization.name ?? '',
    orgAddress: formatOrgAddress(p.organization.address),
    customerName: p.customer.name ?? '',
    currency,
    openBalance: m(p.openBalance),
    overdueBalance: m(p.overdueBalance),
    hasOverdue: toCents(p.overdueBalance) > 0,
    open: p.openInvoices.map((i) => ({
      ...i,
      totalText: m(i.total),
      balanceText: m(i.balanceDue),
      statusLabel: STATUS_LABELS[i.status]?.label ?? i.status,
      overdue: i.status === 'overdue',
    })),
    paid: p.paidInvoices.map((i) => ({ ...i, totalText: m(i.total) })),
    estimates: p.estimates.map((e) => ({
      ...e,
      totalText: m(e.total),
      statusLabel: ESTIMATE_STATUS[e.status] ?? e.status,
    })),
  };
}

/** The `?payment=` value from the URL (TanStack may parse a numeric-looking ref as a number). */
export function paymentRefFrom(search: Record<string, unknown>): string | null {
  const v = search.payment;
  if (v === undefined || v === null || v === '') return null;
  return String(v);
}
