/**
 * Weekly timesheet grid model (UX spec 3.18). Rows of Customer/Project, Service, Billable + rate, Description and
 * one text cell per day of the week. Pure: the page keeps `GridRow[]` in state and calls these helpers.
 *
 * Saving sends the whole week (`PUT /api/ob/timesheets`): every saved cell keeps its id (a cleared one goes with
 * 0 minutes, which deletes it), new cells with time are inserted. Entries the payload leaves out are deleted by the
 * engine, so every row loaded from the week, single entries included, is sent back.
 */
import { parseRate, rateInputText } from '@/lib/rate';
import type {
  Project,
  Timesheet,
  TimesheetCell,
  TimesheetInput,
  TimesheetRow,
  WorkerType,
} from '@/data/types';
import {
  decodeCustomerProject,
  encodeCustomerProject,
  formatDuration,
  MAX_MINUTES,
  parseDuration,
} from './time-logic';

export interface GridCell {
  /** Saved entry id; null for a new cell. */
  id: string | null;
  text: string;
  /** Billed entries can't change their time. */
  locked: boolean;
}

export interface GridRow {
  key: number;
  customerProject: string;
  itemId: string;
  billable: boolean;
  /** Rate per hour as typed. */
  rate: string;
  description: string;
  cells: GridCell[];
}

let seq = 0;

export function blankRow(days = 7, billable = false): GridRow {
  return {
    key: ++seq,
    customerProject: '',
    itemId: '',
    billable,
    rate: '',
    description: '',
    cells: Array.from({ length: days }, () => ({ id: null, text: '', locked: false })),
  };
}

/** Grid rows for a loaded week, plus one blank row to type into. */
export function fromTimesheet(ts: Timesheet, billableByDefault = false): GridRow[] {
  const rows = ts.rows.map((r) => ({
    key: ++seq,
    customerProject: encodeCustomerProject(r.customerId, r.projectId),
    itemId: r.itemId ?? '',
    billable: r.billable,
    rate: rateInputText(r.billRate),
    description: r.description,
    cells: ts.weekDates.map((date) => {
      const c = r.cells.find((x) => x.date === date);
      return c
        ? { id: c.id, text: formatDuration(c.minutes), locked: c.status === 'billed' }
        : { id: null, text: '', locked: false };
    }),
  }));
  return [...rows, blankRow(ts.weekDates.length, billableByDefault)];
}

/** Minutes in a cell; null when the text can't be read or is over 24 hours. */
export function cellMinutes(text: string): number | null {
  const m = parseDuration(text);
  return m === null || m > MAX_MINUTES ? null : m;
}

const valid = (text: string) => cellMinutes(text) ?? 0;

export const rowMinutes = (row: GridRow): number => row.cells.reduce((s, c) => s + valid(c.text), 0);

export function dayTotals(rows: GridRow[], days = 7): number[] {
  return Array.from({ length: days }, (_, i) => rows.reduce((s, r) => s + valid(r.cells[i]?.text ?? ''), 0));
}

export const weekTotal = (rows: GridRow[]): number => rows.reduce((s, r) => s + rowMinutes(r), 0);

/** A row with billed time: the engine locks its customer, service, billable flag and rate. */
export const rowLocked = (r: GridRow): boolean => r.cells.some((c) => c.locked);

const hasTime = (r: GridRow) => r.cells.some((c) => c.id !== null || valid(c.text) > 0);

/** First problem that blocks a save, or null. */
export function gridError(rows: GridRow[], days: number[] = dayTotals(rows)): string | null {
  for (const [i, r] of rows.entries()) {
    const bad = r.cells.findIndex((c) => cellMinutes(c.text) === null);
    if (bad >= 0) return `Row ${i + 1}: enter time as 7:30 or 7.5 (at most 24 hours a day).`;
    // A blank rate is fine: the engine uses the employee's default bill rate, then the service's price.
    if (r.billable && r.rate.trim() && parseRate(r.rate) === null)
      return `Row ${i + 1}: enter the rate as a number with up to 3 decimals.`;
  }
  if (days.some((m) => m > MAX_MINUTES)) return 'A day can’t have more than 24 hours.';
  if (!rows.some(hasTime)) return 'Enter time in at least one day.';
  return null;
}

/** The whole week for `PUT /api/ob/timesheets`. Rows with no saved cells and no time are left out. */
export function toTimesheetInput(
  rows: GridRow[],
  weekDates: string[],
  worker: { workerType: WorkerType; workerId: string },
  projects: Pick<Project, 'id' | 'customerId'>[],
): TimesheetInput {
  const out: TimesheetRow[] = [];
  for (const r of rows) {
    if (!hasTime(r)) continue;
    const { customerId, projectId } = decodeCustomerProject(r.customerProject, projects);
    const cells = weekDates.flatMap((date, i): TimesheetCell[] => {
      const c = r.cells[i];
      if (!c) return [];
      const minutes = valid(c.text);
      if (c.id !== null) return [{ id: c.id, date, minutes }];
      return minutes > 0 ? [{ id: null, date, minutes }] : [];
    });
    out.push({
      customerId,
      projectId,
      itemId: r.itemId || null,
      billable: r.billable,
      billRate: r.billable ? parseRate(r.rate) : null,
      description: r.description.trim(),
      cells,
    });
  }
  return { ...worker, weekOf: weekDates[0] ?? '', rows: out };
}

/**
 * `/time/timesheet` search params: `worker` as `employee:<id>` or `vendor:<id>`, `week` as an ISO date. Anything
 * else is dropped (the router parses `?worker=123` as a number, which the page can't use).
 */
export function timesheetSearch(s: Record<string, unknown>): { worker?: string; week?: string } {
  const out: { worker?: string; week?: string } = {};
  if (typeof s.worker === 'string' && /^(employee|vendor):[^:]+$/.test(s.worker)) out.worker = s.worker;
  if (typeof s.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.week) && !Number.isNaN(Date.parse(s.week)))
    out.week = s.week;
  return out;
}
