import { randomBytes } from 'node:crypto';
import { ServiceError } from '@/modules/Items/ServiceError';

/** Evenbooks B2: pure estimate rules (status, progress-invoicing amounts). */

export type EstimateStatus =
  | 'pending'
  | 'accepted'
  | 'closed'
  | 'rejected'
  | 'converted';

export const ESTIMATE_STATUSES: EstimateStatus[] = [
  'pending',
  'accepted',
  'closed',
  'rejected',
  'converted',
];

export const ERRORS = {
  ESTIMATE_NOT_FOUND: 'ESTIMATE_NOT_FOUND',
  ESTIMATE_LINK_NOT_FOUND: 'ESTIMATE_LINK_NOT_FOUND',
  ESTIMATE_LINK_EXPIRED: 'ESTIMATE_LINK_EXPIRED',
  ESTIMATE_ALREADY_RESPONDED: 'ESTIMATE_ALREADY_RESPONDED',
  ESTIMATE_CLOSED: 'ESTIMATE_CLOSED',
  ESTIMATE_REJECTED: 'ESTIMATE_REJECTED',
  ESTIMATE_STATUS_CONVERTED_IS_AUTOMATIC:
    'ESTIMATE_STATUS_CONVERTED_IS_AUTOMATIC',
  ESTIMATE_HAS_INVOICES: 'ESTIMATE_HAS_INVOICES',
  ESTIMATE_HAS_PROGRESS_INVOICES: 'ESTIMATE_HAS_PROGRESS_INVOICES',
  ESTIMATE_CONVERTED: 'SALE_ESTIMATE_CONVERTED_TO_INVOICE',
  ESTIMATE_LINE_BELOW_INVOICED: 'ESTIMATE_LINE_BELOW_INVOICED',
  ESTIMATE_CONVERTED_LINES_LOCKED: 'ESTIMATE_CONVERTED_LINES_LOCKED',
  ESTIMATE_INVALID_ACCEPTED_DATE: 'ESTIMATE_INVALID_ACCEPTED_DATE',
  ESTIMATE_CUSTOMER_LOCKED: 'ESTIMATE_CUSTOMER_LOCKED',
  INVOICE_CUSTOMER_LOCKED: 'INVOICE_CUSTOMER_LOCKED',
  PROGRESS_INVOICE_EXCEEDS_REMAINING: 'PROGRESS_INVOICE_EXCEEDS_REMAINING',
  PROGRESS_INVOICE_NOTHING_TO_INVOICE: 'PROGRESS_INVOICE_NOTHING_TO_INVOICE',
  PROGRESS_INVOICE_LINE_NOT_FOUND: 'PROGRESS_INVOICE_LINE_NOT_FOUND',
  PROGRESS_INVOICE_INVENTORY_PARTIAL: 'PROGRESS_INVOICE_INVENTORY_PARTIAL',
  PROGRESS_INVOICE_INVALID_PERCENTAGE: 'PROGRESS_INVOICE_INVALID_PERCENTAGE',
  ESTIMATE_INVALID_IDS: 'ESTIMATE_INVALID_IDS',
  PROGRESS_INVOICE_STALE: 'PROGRESS_INVOICE_STALE',
  ESTIMATE_LINK_INVALID_EXPIRY: 'ESTIMATE_LINK_INVALID_EXPIRY',
};

/** Money in thousandths (the engine stores decimal(13,3)). */
export const toMilli = (n: number): number => Math.round(Number(n || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;
export const round2 = (n: number): number =>
  Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export interface EstimateStatusInput {
  approvedAt?: unknown;
  rejectedAt?: unknown;
  convertedToInvoiceAt?: unknown;
  closedAt?: unknown;
}

/** QuickBooks-style status: first match wins (see the design note). */
export function deriveEstimateStatus(e: EstimateStatusInput): EstimateStatus {
  if (e.convertedToInvoiceAt) return 'converted';
  if (e.closedAt) return 'closed';
  if (e.rejectedAt) return 'rejected';
  if (e.approvedAt) return 'accepted';
  return 'pending';
}

export interface EstimateLineInput {
  index: number;
  quantity: number;
  rate: number;
  discount?: number | null;
  discountType?: string | null;
}

/** Line base: quantity x rate - line discount (pre-tax), rounded to thousandths. */
export function lineBase(line: EstimateLineInput): number {
  const gross = Number(line.quantity) * Number(line.rate);
  const discount = Number(line.discount || 0);
  if (!discount) return fromMilli(toMilli(gross));
  const net =
    line.discountType === 'percentage'
      ? gross - gross * discount * 0.01
      : gross - discount;
  return fromMilli(toMilli(net));
}

export interface LineProgress {
  index: number;
  base: number;
  invoiced: number;
  remaining: number;
}

export function buildLineProgress(
  lines: EstimateLineInput[],
  invoicedByIndex: Map<number, number>,
): LineProgress[] {
  return lines.map((line) => {
    const base = lineBase(line);
    const invoiced = invoicedByIndex.get(line.index) || 0;
    return {
      index: line.index,
      base,
      invoiced,
      remaining: fromMilli(toMilli(base) - toMilli(invoiced)),
    };
  });
}

export type ProgressMode = 'percentage' | 'lines' | 'remaining';

export interface ProgressRequest {
  mode: ProgressMode;
  percentage?: number;
  lines?: Array<{ estimateEntryIndex: number; amount: number }>;
}

export class ProgressRuleError extends Error {
  constructor(
    public readonly errorType: string,
    public readonly payload?: unknown,
  ) {
    super(errorType);
  }
}

/**
 * Amounts to invoice per estimate line index. Throws ProgressRuleError on over-invoicing,
 * unknown lines or nothing to invoice.
 */
export function computeProgressAmounts(
  progress: LineProgress[],
  req: ProgressRequest,
): Map<number, number> {
  const out = new Map<number, number>();
  const byIndex = new Map(progress.map((p) => [p.index, p]));

  if (req.mode === 'remaining') {
    for (const p of progress) {
      if (toMilli(p.remaining) > 0) out.set(p.index, p.remaining);
    }
  } else if (req.mode === 'percentage') {
    const pct = Number(req.percentage);
    if (!(pct > 0 && pct <= 100)) {
      throw new ProgressRuleError(ERRORS.PROGRESS_INVOICE_INVALID_PERCENTAGE);
    }
    for (const p of progress) {
      if (toMilli(p.remaining) <= 0) continue;
      let amount = round2((p.base * pct) / 100);
      // Snap to the exact remainder when the rounded share reaches it within 0.01.
      if (toMilli(p.remaining) - toMilli(amount) <= 10) {
        if (toMilli(amount) - toMilli(p.remaining) > 10) {
          throw new ProgressRuleError(
            ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
            { index: p.index, remaining: p.remaining, requested: amount },
          );
        }
        amount = p.remaining;
      }
      if (toMilli(amount) > 0) out.set(p.index, amount);
    }
  } else {
    for (const l of req.lines || []) {
      const p = byIndex.get(Number(l.estimateEntryIndex));
      if (!p) {
        throw new ProgressRuleError(ERRORS.PROGRESS_INVOICE_LINE_NOT_FOUND, {
          index: l.estimateEntryIndex,
        });
      }
      const amount = fromMilli(toMilli(l.amount));
      if (toMilli(amount) <= 0) continue;
      out.set(
        p.index,
        fromMilli(toMilli(out.get(p.index) || 0) + toMilli(amount)),
      );
    }
  }
  for (const [index, amount] of out) {
    const p = byIndex.get(index);
    if (toMilli(amount) > toMilli(p.remaining)) {
      throw new ProgressRuleError(ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING, {
        index,
        remaining: p.remaining,
        requested: amount,
      });
    }
  }
  if (out.size === 0) {
    throw new ProgressRuleError(ERRORS.PROGRESS_INVOICE_NOTHING_TO_INVOICE);
  }
  return out;
}

/** True when every line is fully invoiced after adding `adding` (by index). */
export function isFullyInvoiced(
  progress: LineProgress[],
  adding: Map<number, number> = new Map(),
): boolean {
  return progress.every(
    (p) =>
      toMilli(p.invoiced) + toMilli(adding.get(p.index) || 0) >=
      toMilli(p.base),
  );
}

/**
 * Prorates an estimate-level amount (amount discount or adjustment) to one progress invoice.
 * The invoice that completes the estimate takes the exact remainder.
 */
export function prorateDocumentAmount(
  estimateAmount: number,
  alreadyApplied: number,
  invoicedBaseNow: number,
  estimateBaseTotal: number,
  completes: boolean,
): number {
  const total = Number(estimateAmount || 0);
  if (!total) return 0;
  if (completes) return fromMilli(toMilli(total) - toMilli(alreadyApplied));
  if (!estimateBaseTotal) return 0;
  return round2((total * invoicedBaseNow) / estimateBaseTotal);
}

export interface EstimateDocInput {
  discount?: number | null;
  discountType?: string | null;
  adjustment?: number | null;
  entries?: Array<
    Partial<EstimateLineInput> & {
      itemId?: number | null;
      taxRateId?: number | null;
    }
  >;
}

/**
 * What an edit changes on a fully converted estimate that must stay tied to its invoice:
 * `lines` (line set, item, tax rate or amount), `discount` or `adjustment`; null when only
 * free text (memo, descriptions, dates) changes. Lines are matched by index (position + 1
 * when missing), as the engine stores them.
 */
export function convertedEstimateChange(
  before: EstimateDocInput,
  after: EstimateDocInput,
): 'lines' | 'discount' | 'adjustment' | null {
  const key = (lines: EstimateDocInput['entries'] = []) =>
    lines
      .map((l, i) => ({
        index: Number(l.index || i + 1),
        itemId: l.itemId ? Number(l.itemId) : null,
        taxRateId: l.taxRateId ? Number(l.taxRateId) : null,
        base: toMilli(
          lineBase({
            index: Number(l.index || i + 1),
            quantity: Number(l.quantity || 0),
            rate: Number(l.rate || 0),
            discount: l.discount,
            discountType: l.discountType,
          }),
        ),
      }))
      .sort((a, b) => a.index - b.index);
  const a = key(before.entries);
  const b = key(after.entries);
  if (
    a.length !== b.length ||
    a.some(
      (x, i) =>
        x.index !== b[i].index ||
        x.itemId !== b[i].itemId ||
        x.taxRateId !== b[i].taxRateId ||
        x.base !== b[i].base,
    )
  ) {
    return 'lines';
  }
  const discount = (d: EstimateDocInput) => toMilli(d.discount || 0);
  if (
    discount(before) !== discount(after) ||
    (discount(before) !== 0 &&
      (before.discountType || 'amount') !== (after.discountType || 'amount'))
  ) {
    return 'discount';
  }
  if (toMilli(before.adjustment || 0) !== toMilli(after.adjustment || 0)) {
    return 'adjustment';
  }
  return null;
}

/** 256-bit url-safe token for public acceptance links. */
export function generateAcceptanceToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Most estimate ids one statuses request may ask for (the web list loads up to 1,000 rows). */
export const MAX_STATUS_IDS = 1000;

/**
 * Parses `ids=1,2,3` (or a repeated `ids` query param) into unique positive integers. Anything that is not a
 * positive integer, or more than `MAX_STATUS_IDS` ids, is a 400.
 */
export function parseIdList(raw: unknown): number[] {
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => (v === undefined || v === null ? [] : String(v).split(',')))
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const ids = parts.map(Number);
  if (ids.some((n) => !Number.isSafeInteger(n) || n < 1)) {
    throw new ServiceError(
      ERRORS.ESTIMATE_INVALID_IDS,
      'ids must be positive integers.',
    );
  }
  const unique = [...new Set(ids)];
  if (unique.length > MAX_STATUS_IDS) {
    throw new ServiceError(
      ERRORS.ESTIMATE_INVALID_IDS,
      `At most ${MAX_STATUS_IDS} ids per request.`,
    );
  }
  return unique;
}

export interface EstimateStatusRowEstimate {
  id: number;
  approvedAt?: Date | string | null;
  rejectedAt?: Date | string | null;
  convertedToInvoiceAt?: Date | string | null;
}

export interface EstimateStatusRow {
  estimateId: number;
  status: EstimateStatus;
  /** Some lines are invoiced but the estimate is still open (QuickBooks shows "Partially invoiced"). */
  isPartiallyInvoiced: boolean;
}

/**
 * List statuses for many estimates at once. Full invoicing always converts the estimate, so an open
 * (pending or accepted) estimate with any linked invoice is partially invoiced.
 */
export function buildStatusRows(
  estimates: EstimateStatusRowEstimate[],
  responses: Array<{ estimateId: number; closedAt?: Date | string | null }>,
  linkedEstimateIds: number[],
): EstimateStatusRow[] {
  const closedAt = new Map(responses.map((r) => [r.estimateId, r.closedAt]));
  const linked = new Set(linkedEstimateIds);
  return estimates.map((e) => {
    const status = deriveEstimateStatus({
      approvedAt: e.approvedAt,
      rejectedAt: e.rejectedAt,
      convertedToInvoiceAt: e.convertedToInvoiceAt,
      closedAt: closedAt.get(e.id),
    });
    return {
      estimateId: e.id,
      status,
      isPartiallyInvoiced:
        linked.has(e.id) && (status === 'pending' || status === 'accepted'),
    };
  });
}

export interface AcceptanceLinkView {
  token: string;
  url: string;
  expiresAt: string | null;
}

/** The current acceptance link as the web shows it, or null when there is none or it has expired. */
export function acceptanceLinkView(
  link: { linkId: string; expiryAt?: Date | string | null } | null | undefined,
  baseUrl: string,
  now: Date = new Date(),
): AcceptanceLinkView | null {
  if (!link) return null;
  const expiry = link.expiryAt ? new Date(link.expiryAt) : null;
  if (expiry && expiry.getTime() < now.getTime()) return null;
  return {
    token: link.linkId,
    url: `${baseUrl || ''}/estimate/${link.linkId}`,
    expiresAt: expiry ? expiry.toISOString() : null,
  };
}

/** Customer-facing fields of an estimate line on the public page. */
interface PublicEstimateLineSource {
  index: number;
  item?: { name?: string | null } | null;
  description?: string | null;
  quantity: number;
  rate: number;
}

/**
 * The public (unauthenticated) estimate view: an explicit allowlist of customer-facing fields.
 * The message to the customer is the engine `note`; internal fields (the memo, which lives in
 * `ob_estimate_memos`) and engine fields our app does not show (terms and conditions, ids) are
 * never copied here.
 */
export function publicEstimateView(input: {
  companyName: string | null;
  customerName: string | null;
  estimate: {
    estimateNumber: string;
    estimateDate: Date | string;
    expirationDate: Date | string;
    reference?: string | null;
    note?: string | null;
    currencyCode: string;
    subtotal: number;
    discountAmount: number;
    adjustment: number;
    total: number;
    entries: PublicEstimateLineSource[];
  };
  summary: {
    status: string;
    acceptedBy: string | null;
    acceptedAt: Date | string | null;
    declinedAt: Date | string | null;
    lines: { index: number; amount: number }[];
  };
}) {
  const { estimate, summary } = input;
  return {
    companyName: input.companyName,
    customerName: input.customerName,
    estimateNumber: estimate.estimateNumber,
    estimateDate: estimate.estimateDate,
    expirationDate: estimate.expirationDate,
    reference: estimate.reference ?? null,
    message: estimate.note ?? null,
    currencyCode: estimate.currencyCode,
    subtotal: estimate.subtotal,
    discountAmount: estimate.discountAmount,
    adjustment: estimate.adjustment,
    total: estimate.total,
    status: summary.status,
    acceptedBy: summary.acceptedBy,
    acceptedAt: summary.status === 'accepted' ? summary.acceptedAt : null,
    declinedAt: summary.status === 'rejected' ? summary.declinedAt : null,
    canRespond: summary.status === 'pending',
    lines: estimate.entries.map((e) => ({
      index: e.index,
      itemName: e.item?.name ?? null,
      description: e.description ?? null,
      quantity: e.quantity,
      rate: e.rate,
      amount: summary.lines.find((l) => l.index === e.index)?.amount,
    })),
  };
}

export interface DocumentAmounts {
  discount?: number;
  discountType?: string;
  adjustment?: number;
}

/** Same document discount (amount and type) and adjustment, compared in thousandths. */
export function sameDocumentAmounts(
  a: DocumentAmounts,
  b: DocumentAmounts,
): boolean {
  return (
    toMilli(a.discount) === toMilli(b.discount) &&
    (a.discountType ?? null) === (b.discountType ?? null) &&
    toMilli(a.adjustment) === toMilli(b.adjustment)
  );
}

export const LINK_EXPIRY_MIN_DAYS = 1;
export const LINK_EXPIRY_MAX_DAYS = 365;

/**
 * Days from `today` to an acceptance link's expiry date (`YYYY-MM-DD`, the link expires at the
 * end of that day). Throws ProgressRuleError(ESTIMATE_LINK_INVALID_EXPIRY) unless the date is
 * valid and 1 to 365 days ahead.
 */
export function acceptanceLinkExpiryDays(
  expiryDate: string,
  today: Date = new Date(),
): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(expiryDate ?? ''));
  const date = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    : null;
  const valid =
    date !== null &&
    date.getFullYear() === Number(m[1]) &&
    date.getMonth() === Number(m[2]) - 1 &&
    date.getDate() === Number(m[3]);
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  // Round: a DST change makes a local-midnight difference a few hours off a whole day.
  const days = valid
    ? Math.round((date.getTime() - start.getTime()) / 86_400_000)
    : NaN;
  if (
    !Number.isInteger(days) ||
    days < LINK_EXPIRY_MIN_DAYS ||
    days > LINK_EXPIRY_MAX_DAYS
  ) {
    throw new ProgressRuleError(ERRORS.ESTIMATE_LINK_INVALID_EXPIRY, {
      min: LINK_EXPIRY_MIN_DAYS,
      max: LINK_EXPIRY_MAX_DAYS,
    });
  }
  return days;
}

/**
 * The client address recorded with a public estimate response. `req.ip` honours Express's
 * `trust proxy` setting: X-Forwarded-For is used only when the operator configures it, otherwise
 * it is the socket address (a client cannot spoof it with a header). Truncated to the column size.
 */
export function clientIp(req: {
  ip?: string;
  socket?: { remoteAddress?: string };
}): string | null {
  const ip = req.ip || req.socket?.remoteAddress || null;
  return ip ? ip.slice(0, 64) : null;
}
