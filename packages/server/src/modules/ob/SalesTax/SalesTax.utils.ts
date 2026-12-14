/**
 * Evenbooks C2: pure sales-tax rules (filing periods, combined-rate allocation, tax payment
 * journals, liability aggregation). Money is handled in integer milli-units (the GL column
 * scale, DECIMAL(13,3)) to avoid float drift. See docs/evenbooks/design/c2-sales-tax.md.
 */
import { HttpStatus } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';

export const TAX_PAYMENT_REFERENCE = 'ObTaxPayment';
export const TAX_ADJUSTMENT_REFERENCE = 'ObTaxAdjustment';
export const VOID_NOTE = 'Voided';
/**
 * Purchase-side documents that can post tax to Sales Tax Payable. US sales tax gives no
 * input credit, so their tax does not reduce what an agency is owed; the liability report
 * shows it separately as `purchase_tax`.
 */
export const PURCHASE_TAX_REFERENCES = [
  'Bill',
  'BillPayment',
  'VendorCredit',
  'RefundVendorCredit',
];

export type FilingFrequency = 'monthly' | 'quarterly' | 'annual';
export const FILING_FREQUENCIES: FilingFrequency[] = [
  'monthly',
  'quarterly',
  'annual',
];
export type TaxDocType = 'payment' | 'adjustment';
export const ADJUSTMENT_REASONS = [
  'prior_period_error',
  'credit',
  'penalty_interest',
  'other',
] as const;

export enum SalesTaxError {
  TAX_AGENCY_NOT_FOUND = 'TAX_AGENCY_NOT_FOUND',
  TAX_AGENCY_NAME_EXISTS = 'TAX_AGENCY_NAME_EXISTS',
  TAX_AGENCY_INACTIVE = 'TAX_AGENCY_INACTIVE',
  TAX_AGENCY_PERIODS_IN_USE = 'TAX_AGENCY_PERIODS_IN_USE',
  TAX_PERIOD_START_INVALID = 'TAX_PERIOD_START_INVALID',
  TAX_PERIOD_INVALID = 'TAX_PERIOD_INVALID',
  TAX_PERIOD_IN_FUTURE = 'TAX_PERIOD_IN_FUTURE',
  TAX_PERIOD_FILED = 'TAX_PERIOD_FILED',
  TAX_PERIOD_NOT_FILED = 'TAX_PERIOD_NOT_FILED',
  TAX_RATE_NOT_FOUND = 'TAX_RATE_NOT_FOUND',
  TAX_RATE_IS_COMBINED = 'TAX_RATE_IS_COMBINED',
  TAX_RATE_IN_USE = 'TAX_RATE_IN_USE',
  COMBINED_RATE_NOT_FOUND = 'COMBINED_RATE_NOT_FOUND',
  COMBINED_RATE_COMPONENTS_INVALID = 'COMBINED_RATE_COMPONENTS_INVALID',
  COMBINED_RATE_IN_USE = 'COMBINED_RATE_IN_USE',
  COMPONENT_AGENCY_REQUIRED = 'COMPONENT_AGENCY_REQUIRED',
  COMPONENT_RATE_IN_COMBINED = 'COMPONENT_RATE_IN_COMBINED',
  TAX_PAYMENT_NOT_FOUND = 'TAX_PAYMENT_NOT_FOUND',
  TAX_PAYMENT_ALREADY_VOIDED = 'TAX_PAYMENT_ALREADY_VOIDED',
  TAX_PAYMENT_AMOUNT_INVALID = 'TAX_PAYMENT_AMOUNT_INVALID',
  TAX_PAYMENT_ACCOUNT_INVALID = 'TAX_PAYMENT_ACCOUNT_INVALID',
  TAX_ADJUSTMENT_ACCOUNT_INVALID = 'TAX_ADJUSTMENT_ACCOUNT_INVALID',
  TAX_LEDGER_UNBALANCED = 'TAX_LEDGER_UNBALANCED',
  SALES_TAX_PERIOD_FILED = 'SALES_TAX_PERIOD_FILED',
  TAX_AGENCY_METHOD_LOCKED = 'TAX_AGENCY_METHOD_LOCKED',
  SALES_TAX_DATE_INVALID = 'SALES_TAX_DATE_INVALID',
}

const MESSAGES: Record<SalesTaxError, string> = {
  TAX_AGENCY_NOT_FOUND: 'The tax agency was not found.',
  TAX_AGENCY_NAME_EXISTS: 'A tax agency with this name already exists.',
  TAX_AGENCY_INACTIVE: 'The tax agency is inactive.',
  TAX_AGENCY_PERIODS_IN_USE:
    'The filing frequency and start date cannot change once the agency has a filing, payment or adjustment.',
  TAX_PERIOD_START_INVALID:
    'The first filing period must start on the first day of a month, on or after 2000-01-01.',
  TAX_PERIOD_INVALID:
    "The date is not the start of one of the agency's filing periods.",
  TAX_PERIOD_IN_FUTURE: 'The filing period has not started yet.',
  TAX_PERIOD_FILED:
    'The filing period is filed. Unfile it first, or adjust the next period.',
  TAX_PERIOD_NOT_FILED: 'The filing period is not filed.',
  TAX_RATE_NOT_FOUND: 'The tax rate was not found.',
  TAX_RATE_IS_COMBINED:
    'A combined rate has no agency of its own; assign its component rates instead.',
  TAX_RATE_IN_USE:
    'The tax rate has transactions; it cannot move to another agency.',
  COMBINED_RATE_NOT_FOUND: 'The combined rate was not found.',
  COMBINED_RATE_COMPONENTS_INVALID:
    'A combined rate needs two or more different, existing, non-combined component rates.',
  COMBINED_RATE_IN_USE:
    'The combined rate has transactions; its components cannot change.',
  COMPONENT_AGENCY_REQUIRED: 'Every component rate must belong to an agency.',
  COMPONENT_RATE_IN_COMBINED:
    'The tax rate is part of a combined rate; its rate cannot change and it cannot be deleted or unassigned.',
  TAX_PAYMENT_NOT_FOUND: 'The tax payment or adjustment was not found.',
  TAX_PAYMENT_ALREADY_VOIDED:
    'The tax payment or adjustment is already voided.',
  TAX_PAYMENT_AMOUNT_INVALID:
    'A payment amount must be more than zero; an adjustment cannot be zero.',
  TAX_PAYMENT_ACCOUNT_INVALID:
    'The payment account must be an active bank or cash account.',
  TAX_ADJUSTMENT_ACCOUNT_INVALID:
    'The adjustment account must be an active income or expense account.',
  TAX_LEDGER_UNBALANCED: 'The tax journal does not balance.',
  SALES_TAX_PERIOD_FILED:
    "This transaction's sales tax falls in a filed sales tax period. Unfile that period first, or date the change in an open period.",
  TAX_AGENCY_METHOD_LOCKED:
    'The reporting method cannot change once a period of the agency is filed.',
  SALES_TAX_DATE_INVALID: 'The transaction date is not a valid date.',
};

const NOT_FOUND = new Set<SalesTaxError>([
  SalesTaxError.TAX_AGENCY_NOT_FOUND,
  SalesTaxError.TAX_RATE_NOT_FOUND,
  SalesTaxError.COMBINED_RATE_NOT_FOUND,
  SalesTaxError.TAX_PAYMENT_NOT_FOUND,
]);

export const taxError = (code: SalesTaxError, payload?: any) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    NOT_FOUND.has(code) ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
  );

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => (m === 0 ? 0 : m / 1000);

export const ymd = (d: any): string =>
  d instanceof Date ? moment(d).format('YYYY-MM-DD') : String(d).slice(0, 10);

// ---------------------------------------------------------------- filing periods

const MONTHS: Record<FilingFrequency, number> = {
  monthly: 1,
  quarterly: 3,
  annual: 12,
};

export interface FilingPeriod {
  periodStart: string;
  periodEnd: string;
}

/** Earliest agency start date: bounds how many filing periods an agency can have. */
export const MIN_AGENCY_START = '2000-01-01';

/** Most filing periods one listing returns (the most recent ones). */
export const MAX_LISTED_PERIODS = 120;

/** The agency's first filing period must start on the 1st of a month, from 2000-01-01. */
export function validateStartDate(date: any): string {
  const m = moment(ymd(date), 'YYYY-MM-DD', true);
  if (
    !m.isValid() ||
    m.date() !== 1 ||
    m.format('YYYY-MM-DD') < MIN_AGENCY_START
  ) {
    throw taxError(SalesTaxError.TAX_PERIOD_START_INVALID);
  }
  return m.format('YYYY-MM-DD');
}

const monthIndex = (d: string) => {
  const m = moment(d, 'YYYY-MM-DD');
  return m.year() * 12 + m.month();
};

const periodAt = (
  startDate: string,
  frequency: FilingFrequency,
  n: number,
): FilingPeriod => {
  const len = MONTHS[frequency];
  const start = moment(startDate, 'YYYY-MM-DD').add(n * len, 'months');
  const end = start.clone().add(len, 'months').subtract(1, 'day');
  return {
    periodStart: start.format('YYYY-MM-DD'),
    periodEnd: end.format('YYYY-MM-DD'),
  };
};

const periodNumber = (
  startDate: string,
  frequency: FilingFrequency,
  date: string,
) =>
  Math.floor(
    (monthIndex(ymd(date)) - monthIndex(ymd(startDate))) / MONTHS[frequency],
  );

/** The filing period containing `date`. Throws TAX_PERIOD_INVALID before the first period. */
export function periodFor(
  startDate: any,
  frequency: FilingFrequency,
  date: any,
): FilingPeriod {
  if (ymd(date) < ymd(startDate)) {
    throw taxError(SalesTaxError.TAX_PERIOD_INVALID);
  }
  return periodAt(
    ymd(startDate),
    frequency,
    periodNumber(startDate, frequency, date),
  );
}

/** The filing period that starts exactly on `periodStart`. */
export function periodFromStart(
  startDate: any,
  frequency: FilingFrequency,
  periodStart: any,
): FilingPeriod {
  const period = periodFor(startDate, frequency, periodStart);
  if (period.periodStart !== ymd(periodStart)) {
    throw taxError(SalesTaxError.TAX_PERIOD_INVALID);
  }
  return period;
}

/**
 * Periods from the agency start (or the period containing `fromDate`, if later) through
 * the period containing `toDate`.
 */
export function listPeriods(
  startDate: any,
  frequency: FilingFrequency,
  toDate: any,
  fromDate?: any,
): FilingPeriod[] {
  const start = ymd(startDate);
  if (ymd(toDate) < start) return [];
  const first =
    fromDate && ymd(fromDate) > start
      ? periodNumber(start, frequency, fromDate)
      : 0;
  const last = periodNumber(start, frequency, toDate);
  const out: FilingPeriod[] = [];
  for (let n = first; n <= last; n += 1) {
    out.push(periodAt(start, frequency, n));
  }
  return out;
}

/**
 * The filing periods a listing shows: `toDate` (default today) is clamped to the period
 * one filing period after today, and only the most recent `max` periods are kept, with
 * `truncated` set when older ones were dropped. Bounds the per-period queries whatever
 * dates the caller sends.
 */
export function boundedPeriods(
  startDate: any,
  frequency: FilingFrequency,
  q: { fromDate?: any; toDate?: any; today: string },
  max: number = MAX_LISTED_PERIODS,
): { periods: FilingPeriod[]; truncated: boolean } {
  const start = ymd(startDate);
  const cap = moment(q.today, 'YYYY-MM-DD')
    .add(MONTHS[frequency], 'months')
    .format('YYYY-MM-DD');
  const requested = q.toDate ? ymd(q.toDate) : q.today;
  const toDate = requested < cap ? requested : cap;
  if (toDate < start) return { periods: [], truncated: false };
  const last = periodNumber(start, frequency, toDate);
  const wanted =
    q.fromDate && ymd(q.fromDate) > start
      ? periodNumber(start, frequency, q.fromDate)
      : 0;
  const first = Math.max(wanted, last - max + 1);
  const periods: FilingPeriod[] = [];
  for (let n = first; n <= last; n += 1) {
    periods.push(periodAt(start, frequency, n));
  }
  return { periods, truncated: first > wanted };
}

// ------------------------------------------------------- combined-rate allocation

export interface RateComponent {
  taxRateId: number;
  rate: number | string;
}

/**
 * Splits a combined-rate tax amount (milli-units) among its components in proportion to
 * their rates, to the cent, with largest-remainder rounding, so the parts add up exactly.
 * A sub-cent residual stays on the component with the largest rate. Zero rates split equally.
 */
export function allocateCombined(
  amountMilli: number,
  components: RateComponent[],
): Record<number, number> {
  const out: Record<number, number> = {};
  if (components.length === 0) return out;
  const sign = amountMilli < 0 ? -1 : 1;
  const abs = Math.abs(Math.round(amountMilli));
  const cents = Math.floor(abs / 10);
  const residual = abs - cents * 10;

  let weights = components.map((c) => toMilli(c.rate));
  if (weights.every((w) => w <= 0)) weights = components.map(() => 1);
  weights = weights.map((w) => Math.max(w, 0));
  const total = weights.reduce((a, w) => a + w, 0);

  const shares = weights.map((w, i) => ({
    i,
    base: Math.floor((cents * w) / total),
    rem: (cents * w) % total,
  }));
  let left = cents - shares.reduce((a, s) => a + s.base, 0);
  [...shares]
    .sort((a, b) => b.rem - a.rem || a.i - b.i)
    .forEach((s) => {
      if (left > 0) {
        s.base += 1;
        left -= 1;
      }
    });
  const largest = weights.indexOf(Math.max(...weights));
  components.forEach((c, i) => {
    const milli = shares[i].base * 10 + (i === largest ? residual : 0);
    out[c.taxRateId] = milli === 0 ? 0 : sign * milli;
  });
  return out;
}

// ------------------------------------------------------------ tax payment journal

export interface TaxDocLike {
  id: number;
  type: TaxDocType;
  date: any;
  amount: number | string;
  currencyCode: string;
  bankAccountId?: number | null;
  accountId?: number | null;
  referenceNo?: string | null;
  memo?: string | null;
  userId?: number | null;
}

/**
 * Payment: Dr Sales Tax Payable / Cr bank. Adjustment (signed amount, + increases owed):
 * increase = Dr adjustment account / Cr Sales Tax Payable; decrease = the reverse.
 * Row order: the liability row first. Rows have no basis (count in cash and accrual).
 */
export function buildTaxPaymentEntries(
  doc: TaxDocLike,
  liabilityAccountId: number,
  accountNormals: Record<number, string>,
): ILedgerEntry[] {
  const m = toMilli(doc.amount);
  if (doc.type === 'payment' ? m <= 0 : m === 0) {
    throw taxError(SalesTaxError.TAX_PAYMENT_AMOUNT_INVALID);
  }
  const otherId = doc.type === 'payment' ? doc.bankAccountId : doc.accountId;
  if (!otherId) {
    throw taxError(
      doc.type === 'payment'
        ? SalesTaxError.TAX_PAYMENT_ACCOUNT_INVALID
        : SalesTaxError.TAX_ADJUSTMENT_ACCOUNT_INVALID,
    );
  }
  const common = {
    currencyCode: doc.currencyCode,
    exchangeRate: 1,
    date: ymd(doc.date),
    transactionType:
      doc.type === 'payment' ? TAX_PAYMENT_REFERENCE : TAX_ADJUSTMENT_REFERENCE,
    transactionId: doc.id,
    transactionNumber: doc.referenceNo || undefined,
    referenceNumber: doc.referenceNo || undefined,
    userId: doc.userId ?? undefined,
    note: doc.memo || undefined,
  };
  // Liability side: payments and decreases debit it, increases credit it.
  const liabilityDebit = doc.type === 'payment' || m < 0;
  const amount = fromMilli(Math.abs(m));
  const entries: ILedgerEntry[] = [
    {
      ...common,
      accountId: liabilityAccountId,
      accountNormal: accountNormals[liabilityAccountId] || 'credit',
      debit: liabilityDebit ? amount : 0,
      credit: liabilityDebit ? 0 : amount,
      index: 1,
    } as ILedgerEntry,
    {
      ...common,
      accountId: otherId,
      accountNormal: accountNormals[otherId] || 'debit',
      debit: liabilityDebit ? 0 : amount,
      credit: liabilityDebit ? amount : 0,
      index: 2,
    } as ILedgerEntry,
  ];
  if (!isBalanced(entries)) {
    throw taxError(SalesTaxError.TAX_LEDGER_UNBALANCED);
  }
  return entries;
}

/** Reversing rows for a void: same reference and date, sides swapped, note `Voided`. */
export function reverseEntries(entries: ILedgerEntry[]): ILedgerEntry[] {
  return entries.map((e) => ({
    ...e,
    debit: e.credit,
    credit: e.debit,
    note: VOID_NOTE,
  }));
}

export function isBalanced(
  entries: Array<{ debit: unknown; credit: unknown }>,
): boolean {
  const d = entries.reduce((a, e) => a + toMilli(e.debit), 0);
  const c = entries.reduce((a, e) => a + toMilli(e.credit), 0);
  return d === c;
}

// ------------------------------------------------------------ liability aggregation

export interface LiabilityInput {
  agencies: Array<{ id: number; name: string }>;
  /** Every engine tax rate (including deleted ones still referenced by the GL). */
  rates: Record<number, { name: string; rate: number | string }>;
  /** Component/simple rate -> agency. */
  rateAgency: Record<number, number>;
  /** Combined rate -> components. */
  components: Record<number, RateComponent[]>;
  /** Tax-payable GL rows, excluding rows posted by tax payments/adjustments. */
  glRows: Array<{
    taxRateId: number | null;
    credit: number | string;
    debit: number | string;
  }>;
  /** Live (not voided) tax payments and adjustments. */
  docs: Array<{ agencyId: number; type: TaxDocType; amount: number | string }>;
  agencyId?: number | null;
}

export interface LiabilityRateLine {
  taxRateId: number;
  name: string;
  rate: number;
  collected: number;
}

export interface AgencyLiability {
  agencyId: number;
  agencyName: string;
  collected: number;
  adjusted: number;
  paid: number;
  owed: number;
  rates: LiabilityRateLine[];
}

export interface LiabilityResult {
  agencies: AgencyLiability[];
  unassigned: {
    collected: number;
    other: number;
    owed: number;
    rates: LiabilityRateLine[];
  };
  totals: { collected: number; adjusted: number; paid: number; owed: number };
}

/**
 * Sales tax liability per agency. Collected = net tax (credits - debits) on the agency's
 * rates, a combined rate's tax split among its components. Owed = collected + adjusted - paid.
 * Rates with no agency, and tax-payable rows with no rate, go to `unassigned`.
 */
export function aggregateLiability(input: LiabilityInput): LiabilityResult {
  // Net collected per (component) rate, milli-units.
  const netByRate = new Map<number, number>();
  let otherMilli = 0;
  const add = (id: number, m: number) =>
    netByRate.set(id, (netByRate.get(id) || 0) + m);
  for (const row of input.glRows) {
    const m = toMilli(row.credit) - toMilli(row.debit);
    if (row.taxRateId === null || row.taxRateId === undefined) {
      otherMilli += m;
    } else {
      add(row.taxRateId, m);
    }
  }
  const collectedByRate = new Map<number, number>();
  for (const [rateId, m] of netByRate) {
    const comps = input.components[rateId];
    if (comps && comps.length) {
      const parts = allocateCombined(m, comps);
      for (const [cid, pm] of Object.entries(parts)) {
        collectedByRate.set(
          Number(cid),
          (collectedByRate.get(Number(cid)) || 0) + pm,
        );
      }
    } else {
      collectedByRate.set(rateId, (collectedByRate.get(rateId) || 0) + m);
    }
  }
  const rateLine = (id: number, m: number): LiabilityRateLine => ({
    taxRateId: id,
    name: input.rates[id]?.name ?? `#${id}`,
    rate: Number(input.rates[id]?.rate ?? 0),
    collected: fromMilli(m),
  });

  const agencies = input.agencies
    .filter((a) => !input.agencyId || a.id === input.agencyId)
    .map((a) => {
      const rateIds = new Set<number>(
        Object.entries(input.rateAgency)
          .filter(([, ag]) => ag === a.id)
          .map(([id]) => Number(id))
          .filter((id) => !input.components[id]),
      );
      const rates = [...rateIds]
        .sort((x, y) => x - y)
        .map((id) => rateLine(id, collectedByRate.get(id) || 0));
      const collected = [...rateIds].reduce(
        (s, id) => s + (collectedByRate.get(id) || 0),
        0,
      );
      const docs = input.docs.filter((d) => d.agencyId === a.id);
      const adjusted = docs
        .filter((d) => d.type === 'adjustment')
        .reduce((s, d) => s + toMilli(d.amount), 0);
      const paid = docs
        .filter((d) => d.type === 'payment')
        .reduce((s, d) => s + toMilli(d.amount), 0);
      return {
        agencyId: a.id,
        agencyName: a.name,
        collectedMilli: collected,
        adjustedMilli: adjusted,
        paidMilli: paid,
        rates,
      };
    });

  const knownAgencies = new Set(input.agencies.map((a) => a.id));
  const unassignedRates = input.agencyId
    ? []
    : [...collectedByRate.entries()]
        .filter(
          ([id]) =>
            !input.components[id] &&
            !knownAgencies.has(input.rateAgency[id] as number),
        )
        .sort(([x], [y]) => x - y);
  const unassignedCollected = unassignedRates.reduce((s, [, m]) => s + m, 0);
  const other = input.agencyId ? 0 : otherMilli;

  const sum = (k: 'collectedMilli' | 'adjustedMilli' | 'paidMilli') =>
    agencies.reduce((s, a) => s + a[k], 0);
  const totalCollected = sum('collectedMilli') + unassignedCollected;
  const totalAdjusted = sum('adjustedMilli');
  const totalPaid = sum('paidMilli');

  return {
    agencies: agencies.map((a) => ({
      agencyId: a.agencyId,
      agencyName: a.agencyName,
      collected: fromMilli(a.collectedMilli),
      adjusted: fromMilli(a.adjustedMilli),
      paid: fromMilli(a.paidMilli),
      owed: fromMilli(a.collectedMilli + a.adjustedMilli - a.paidMilli),
      rates: a.rates,
    })),
    unassigned: {
      collected: fromMilli(unassignedCollected),
      other: fromMilli(other),
      owed: fromMilli(unassignedCollected + other),
      rates: unassignedRates.map(([id, m]) => rateLine(id, m)),
    },
    totals: {
      collected: fromMilli(totalCollected),
      adjusted: fromMilli(totalAdjusted),
      paid: fromMilli(totalPaid),
      owed: fromMilli(totalCollected + totalAdjusted - totalPaid + other),
    },
  };
}

/** Whether a combined rate's percentage equals the sum of its components (to 0.001%). */
export function combinedRateValue(components: RateComponent[]): number {
  return fromMilli(components.reduce((s, c) => s + toMilli(c.rate), 0));
}
