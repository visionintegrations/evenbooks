/**
 * Evenbooks M7.2: pure rules for time activities (non-posting) and labor cost.
 * Duration is integer minutes; rates are DECIMAL(13,3). All money is computed in BigInt
 * (rates in thousandths, results in cents), rounded half up, never with floats.
 * See docs/evenbooks/design/m7-projects-time.md.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

export type WorkerType = 'employee' | 'vendor';
export const WORKER_TYPES: WorkerType[] = ['employee', 'vendor'];
export type TimeStatus = 'unbilled' | 'billed';
export const MAX_MINUTES_PER_ENTRY = 1440;

export enum TimeError {
  TIME_ACTIVITY_NOT_FOUND = 'TIME_ACTIVITY_NOT_FOUND',
  TIME_INVALID_DURATION = 'TIME_INVALID_DURATION',
  TIME_ITEM_NOT_SERVICE = 'TIME_ITEM_NOT_SERVICE',
  TIME_RATE_REQUIRED = 'TIME_RATE_REQUIRED',
  TIME_CUSTOMER_REQUIRED = 'TIME_CUSTOMER_REQUIRED',
  TIME_ACTIVITY_BILLED = 'TIME_ACTIVITY_BILLED',
  TIME_ACTIVITY_NOT_UNBILLED = 'TIME_ACTIVITY_NOT_UNBILLED',
  TIME_ACTIVITY_NOT_BILLABLE = 'TIME_ACTIVITY_NOT_BILLABLE',
  TIME_ACTIVITY_CHANGED = 'TIME_ACTIVITY_CHANGED',
  TIME_ACTIVITY_DUPLICATE = 'TIME_ACTIVITY_DUPLICATE',
  TIME_CUSTOMER_MISMATCH = 'TIME_CUSTOMER_MISMATCH',
  TIME_WORKER_NOT_FOUND = 'TIME_WORKER_NOT_FOUND',
  TIME_TIMESHEET_TOO_LARGE = 'TIME_TIMESHEET_TOO_LARGE',
  TIME_TIMESHEET_DATE_OUTSIDE_WEEK = 'TIME_TIMESHEET_DATE_OUTSIDE_WEEK',
  TIME_TIMESHEET_ENTRY_UNKNOWN = 'TIME_TIMESHEET_ENTRY_UNKNOWN',
  TIME_PROJECT_MISMATCH = 'TIME_PROJECT_MISMATCH',
  TIME_PROJECTS_MIXED = 'TIME_PROJECTS_MIXED',
  TIME_FOREIGN_CURRENCY_UNSUPPORTED = 'TIME_FOREIGN_CURRENCY_UNSUPPORTED',
  CUSTOMER_NOT_FOUND = 'CUSTOMER_NOT_FOUND',
  ITEM_NOT_FOUND = 'ITEM_NOT_FOUND',
}

const MESSAGES: Record<TimeError, string> = {
  TIME_ACTIVITY_NOT_FOUND: 'The time entry was not found.',
  TIME_INVALID_DURATION:
    'Enter a duration between 1 minute and 24 hours (end time after start time, break shorter than the span).',
  TIME_ITEM_NOT_SERVICE: 'Pick a sellable service or non-inventory item.',
  TIME_RATE_REQUIRED: 'Billable time needs a rate per hour of zero or more.',
  TIME_CUSTOMER_REQUIRED: 'Billable time needs a customer or project.',
  TIME_ACTIVITY_BILLED:
    'The time entry is on an invoice. Only its description can change.',
  TIME_ACTIVITY_NOT_UNBILLED:
    'The time entry is already on another invoice or is not billable.',
  TIME_ACTIVITY_NOT_BILLABLE: 'The time entry is not billable.',
  TIME_ACTIVITY_CHANGED:
    'The time entry changed while the invoice was being saved. Try again.',
  TIME_ACTIVITY_DUPLICATE: 'A time entry is selected more than once.',
  TIME_CUSTOMER_MISMATCH:
    'The time entry belongs to another customer than the invoice or project.',
  TIME_WORKER_NOT_FOUND: 'The employee or vendor was not found.',
  TIME_TIMESHEET_TOO_LARGE: 'A timesheet can hold at most 200 entries.',
  TIME_TIMESHEET_DATE_OUTSIDE_WEEK:
    'Every timesheet cell must fall inside the chosen week.',
  TIME_TIMESHEET_ENTRY_UNKNOWN:
    'A timesheet cell refers to a time entry outside this worker and week.',
  TIME_PROJECT_MISMATCH:
    'The time entry belongs to another project than the invoice. Change the invoice project or pick time from that project.',
  TIME_PROJECTS_MIXED:
    'The selected time entries belong to different projects (or some have no project). Bill each project on its own invoice.',
  TIME_FOREIGN_CURRENCY_UNSUPPORTED:
    "Time can't be billed on an invoice in a foreign currency yet (time rates are in the home currency). Add the hours as an ordinary line instead.",
  CUSTOMER_NOT_FOUND: 'The customer was not found.',
  ITEM_NOT_FOUND: 'The product or service was not found.',
};

/**
 * Evenbooks M8-FX R16: time rates are in the home currency, so time is not
 * billed onto an invoice for a foreign-currency customer (converting at the
 * invoice rate is a follow-up).
 */
export function validateTimeInvoiceCurrency(
  customerCurrency: string | null | undefined,
  homeCurrency: string | null | undefined,
): void {
  if (customerCurrency && homeCurrency && customerCurrency !== homeCurrency) {
    throw timeError(TimeError.TIME_FOREIGN_CURRENCY_UNSUPPORTED, {
      currencyCode: customerCurrency,
    });
  }
}

export function timeError(type: TimeError, payload?: unknown) {
  const notFound = [
    TimeError.TIME_ACTIVITY_NOT_FOUND,
    TimeError.TIME_WORKER_NOT_FOUND,
    TimeError.CUSTOMER_NOT_FOUND,
    TimeError.ITEM_NOT_FOUND,
  ].includes(type);
  return new ServiceError(
    type,
    MESSAGES[type],
    payload,
    notFound ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
  );
}

/* ----------------------------- exact decimals ----------------------------- */

/** Parses a non-negative DECIMAL(13,3) (string or number) into thousandths. */
export function rateToMilli(value: unknown): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  const text =
    typeof value === 'number' ? value.toFixed(4) : String(value).trim();
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || text === '' || text === '.') {
    throw new Error(`Not a non-negative decimal: ${String(value)}`);
  }
  const whole = match[1] || '0';
  const fraction = ((match[2] || '') + '0000').slice(0, 4);
  let milli = BigInt(whole) * 1000n + BigInt(fraction.slice(0, 3));
  if (Number(fraction[3]) >= 5) milli += 1n;
  return milli;
}

/** Integer division rounded half up (non-negative operands). */
const divHalfUp = (n: bigint, d: bigint): bigint => (n * 2n + d) / (2n * d);

/** Cents (or hundredths) as a fixed 2-decimal string, e.g. 3300n → "33.00". */
export const centsToString = (cents: bigint): string => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

export const centsToNumber = (cents: bigint): number =>
  Number(centsToString(cents));

/** Thousandths as a plain number (for DECIMAL(13,3) wire values). */
export const milliToNumber = (milli: bigint): number => {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  return Number(
    `${negative ? '-' : ''}${abs / 1000n}.${String(abs % 1000n).padStart(3, '0')}`,
  );
};

/** billable_hours = round_half_up(minutes / 60, 2), in hundredths of an hour. */
export const billableHoursCenti = (minutes: number): bigint =>
  divHalfUp(BigInt(minutes) * 100n, 60n);

/** billable_amount = round_half_up(billable_hours × bill_rate, 2), in cents. */
export const billableAmountCents = (
  minutes: number,
  billRate: unknown,
): bigint =>
  divHalfUp(billableHoursCenti(minutes) * rateToMilli(billRate), 1000n);

/** labor_cost = round_half_up(minutes × cost_rate / 60, 2), in cents. */
export const laborCostCents = (minutes: number, costRate: unknown): bigint =>
  divHalfUp(BigInt(minutes) * rateToMilli(costRate), 600n);

/** Quantity × rate of an invoice line rounded half up to cents (both DECIMAL(13,3)). */
export const lineAmountCents = (quantity: unknown, rate: unknown): bigint =>
  divHalfUp(rateToMilli(quantity) * rateToMilli(rate), 10000n);

/* -------------------------------- duration -------------------------------- */

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export const parseClock = (value: string): number | null => {
  const m = HHMM.exec(String(value || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export interface DurationInput {
  minutes?: number | null;
  startTime?: string | null;
  endTime?: string | null;
  breakMinutes?: number | null;
}

/**
 * Minutes of a time entry: start/end/break when both times are given (end after start,
 * same day), otherwise `minutes`. Throws TIME_INVALID_DURATION outside 1..1440.
 */
export function resolveMinutes(input: DurationInput): {
  minutes: number;
  startTime: string | null;
  endTime: string | null;
  breakMinutes: number | null;
} {
  const invalid = () => timeError(TimeError.TIME_INVALID_DURATION);
  if (input.startTime || input.endTime) {
    const start = parseClock(input.startTime || '');
    const end = parseClock(input.endTime || '');
    const brk = Number(input.breakMinutes || 0);
    if (start === null || end === null || !Number.isInteger(brk) || brk < 0) {
      throw invalid();
    }
    const minutes = end - start - brk;
    if (end <= start || minutes < 1) throw invalid();
    return {
      minutes,
      startTime: input.startTime!.trim().padStart(5, '0'),
      endTime: input.endTime!.trim().padStart(5, '0'),
      breakMinutes: brk || null,
    };
  }
  const minutes = Number(input.minutes);
  if (
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > MAX_MINUTES_PER_ENTRY
  ) {
    throw invalid();
  }
  return { minutes, startTime: null, endTime: null, breakMinutes: null };
}

/* ------------------------------- cost rates ------------------------------- */

export interface CostRateRow {
  costRate: number | string;
  effectiveFrom: string | Date;
}

const isoDate = (v: string | Date): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : String(v).slice(0, 10);

/** The cost rate in effect on `date`: the latest row with effective_from ≤ date (null if none). */
export function effectiveCostRate(
  rows: CostRateRow[],
  date: string,
): string | null {
  const day = isoDate(date);
  let best: CostRateRow | null = null;
  for (const row of rows) {
    const from = isoDate(row.effectiveFrom);
    if (from > day) continue;
    if (!best || from > isoDate(best.effectiveFrom)) best = row;
  }
  return best ? String(best.costRate) : null;
}

/* ------------------------------ billing rules ----------------------------- */

export interface TimeActivityLike {
  id: number;
  workerType?: string;
  customerId?: number | null;
  projectId?: number | null;
  itemId?: number | null;
  minutes: number;
  billable: boolean | number;
  billRate?: number | string | null;
  status: TimeStatus | string;
  invoiceId?: number | null;
  date?: string | Date;
  description?: string | null;
}

/** Re-checks the time entries an invoice is pulling (wrapper and, under lock, the subscriber). */
export function validateTimeForInvoice(
  activities: TimeActivityLike[],
  requestedIds: number[],
  customerId: number,
  invoiceId?: number,
) {
  if (new Set(requestedIds).size !== requestedIds.length) {
    throw timeError(TimeError.TIME_ACTIVITY_DUPLICATE);
  }
  const byId = new Map(activities.map((a) => [a.id, a]));
  for (const id of requestedIds) {
    const a = byId.get(id);
    if (!a) throw timeError(TimeError.TIME_ACTIVITY_NOT_FOUND, { id });
    if (
      !a.billable ||
      !a.itemId ||
      a.billRate === null ||
      a.billRate === undefined
    ) {
      throw timeError(TimeError.TIME_ACTIVITY_NOT_BILLABLE, { id });
    }
    if (Number(a.customerId) !== Number(customerId)) {
      throw timeError(TimeError.TIME_CUSTOMER_MISMATCH, { id });
    }
    if (a.status !== 'unbilled') {
      throw timeError(
        invoiceId && Number(a.invoiceId) === Number(invoiceId)
          ? TimeError.TIME_ACTIVITY_DUPLICATE
          : TimeError.TIME_ACTIVITY_NOT_UNBILLED,
        { id },
      );
    }
  }
}

const toProjectId = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v);
/** Anything billed on an invoice that carries its own project (time entries, billable charges). */
export type ProjectTagged = Pick<TimeActivityLike, 'id' | 'projectId'>;
const projectOf = (a: ProjectTagged) => toProjectId(a.projectId);

/**
 * AR3a: the invoice project that billed time posts its income under. With no header
 * project, entries that all share one project give the invoice that project. Entries
 * that span projects, or carry another project than the header, are refused.
 * M7-3b: the B3 invoice wrapper passes time entries and billable charges together.
 * @returns the invoice header project to use (null = none)
 */
export function resolveTimeInvoiceProject(
  activities: ProjectTagged[],
  headerProjectId: number | string | null | undefined,
): number | null {
  const header = toProjectId(headerProjectId);
  if (!activities.length) return header;
  if (header !== null) {
    const other = activities.find(
      (a) => projectOf(a) !== null && projectOf(a) !== header,
    );
    if (other) {
      throw timeError(TimeError.TIME_PROJECT_MISMATCH, { id: other.id });
    }
    return header;
  }
  const projects = new Set(activities.map(projectOf));
  if (projects.size > 1) throw timeError(TimeError.TIME_PROJECTS_MIXED);
  return [...projects][0];
}

/** Ids of linked time entries whose own project differs from the invoice project. */
export const timeProjectConflicts = (
  activities: ProjectTagged[],
  headerProjectId: number | string | null | undefined,
): number[] => {
  const header = toProjectId(headerProjectId);
  return activities
    .filter((a) => projectOf(a) !== null && projectOf(a) !== header)
    .map((a) => a.id);
};

const dateText = (d?: string | Date) => (d ? isoDate(d as any) : '');

/** One invoice line per time entry: service item, qty = billable hours, rate = bill rate. */
export function timeInvoiceEntries(
  activities: TimeActivityLike[],
  startIndex: number,
  workerNames: Map<string, string>,
) {
  let index = startIndex;
  return activities.map((a) => {
    index += 1;
    const worker = workerNames.get(`${a.workerType}:${(a as any).workerId}`);
    const description = [dateText(a.date), worker, a.description]
      .filter((x) => x && String(x).trim())
      .join(' - ')
      .slice(0, 1000);
    return {
      index,
      itemId: Number(a.itemId),
      description,
      quantity: Number(centsToString(billableHoursCenti(a.minutes))),
      rate: milliToNumber(rateToMilli(a.billRate)),
    };
  });
}

export interface InvoiceLineLike {
  index: number;
  itemId?: number | null;
  quantity: number | string;
  rate: number | string;
}

const sameLine = (a: TimeActivityLike, line: InvoiceLineLike) =>
  Number(line.itemId) === Number(a.itemId) &&
  rateToMilli(line.quantity) === billableHoursCenti(a.minutes) * 10n &&
  rateToMilli(line.rate) === rateToMilli(a.billRate);

/**
 * Matches time entries to invoice lines with the same item, quantity (billable hours) and
 * rate. Entries are matched oldest id first, each line used once.
 * @returns line index per matched time entry id; unmatched ids are absent.
 */
export function matchTimeToLines(
  activities: TimeActivityLike[],
  lines: InvoiceLineLike[],
): Map<number, number> {
  const used = new Set<number>();
  const out = new Map<number, number>();
  const ordered = [...lines].sort((a, b) => a.index - b.index);
  for (const a of [...activities].sort((x, y) => x.id - y.id)) {
    const line = ordered.find((l) => !used.has(l.index) && sameLine(a, l));
    if (line) {
      used.add(line.index);
      out.set(a.id, line.index);
    }
  }
  return out;
}

/** Fields a billed entry may not change (AR6); description may. */
export const LOCKED_FIELDS = [
  'workerType',
  'workerId',
  'date',
  'customerId',
  'projectId',
  'itemId',
  'minutes',
  'billable',
  'billRate',
] as const;

export function lockedFieldsChanged(
  current: Record<string, any>,
  next: Record<string, any>,
): string[] {
  const norm = (k: string, v: any) => {
    if (v === null || v === undefined || v === '') return '';
    if (k === 'billable') return v ? '1' : '0';
    if (k === 'billRate') return String(rateToMilli(v));
    if (k === 'date') return isoDate(v);
    return String(v);
  };
  return LOCKED_FIELDS.filter(
    (k) => k in next && norm(k, current[k]) !== norm(k, next[k]),
  );
}

/* -------------------------------- timesheet ------------------------------- */

export interface TimesheetCell {
  id?: number | null;
  date: string;
  minutes: number;
}

export interface ExistingCell {
  id: number;
  date: string | Date;
  status: string;
  billable: boolean | number;
}

/**
 * Diffs a whole-week timesheet against the worker's saved entries for that week.
 * Cells with an id update that entry (0 minutes deletes it); cells without an id and
 * minutes > 0 insert; saved unbilled entries no cell mentions are deleted; billed
 * entries are never deleted by a timesheet save.
 */
export function diffTimesheet<T extends TimesheetCell>(
  existing: ExistingCell[],
  cells: T[],
  weekDates: string[],
): { inserts: T[]; updates: T[]; deletes: number[] } {
  if (cells.length > 200) throw timeError(TimeError.TIME_TIMESHEET_TOO_LARGE);
  const week = new Set(weekDates);
  const byId = new Map(existing.map((e) => [e.id, e]));
  const seen = new Set<number>();
  const inserts: T[] = [];
  const updates: T[] = [];
  const deletes: number[] = [];
  for (const cell of cells) {
    if (!week.has(String(cell.date).slice(0, 10))) {
      throw timeError(TimeError.TIME_TIMESHEET_DATE_OUTSIDE_WEEK, {
        date: cell.date,
      });
    }
    const minutes = Number(cell.minutes || 0);
    if (cell.id) {
      const saved = byId.get(Number(cell.id));
      if (!saved || seen.has(saved.id)) {
        throw timeError(TimeError.TIME_TIMESHEET_ENTRY_UNKNOWN, {
          id: cell.id,
        });
      }
      seen.add(saved.id);
      if (minutes === 0) {
        if (saved.status === 'billed' && saved.billable) {
          throw timeError(TimeError.TIME_ACTIVITY_BILLED, { id: saved.id });
        }
        deletes.push(saved.id);
      } else updates.push(cell);
    } else if (minutes > 0) inserts.push(cell);
  }
  for (const e of existing) {
    if (seen.has(e.id)) continue;
    if (e.status === 'billed' && e.billable) continue;
    deletes.push(e.id);
  }
  return { inserts, updates, deletes };
}

/** The 7 ISO dates of the week containing `day`, starting on `weekStart` (0 = Sunday). */
export function weekDatesOf(day: string, weekStart: number): string[] {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const offset = (base.getUTCDay() - weekStart + 7) % 7;
  const out: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const t = new Date(Date.UTC(y, m - 1, d - offset + i));
    out.push(t.toISOString().slice(0, 10));
  }
  return out;
}
