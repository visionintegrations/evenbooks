/**
 * Pure rules for time entries (design/m7-projects-time-web.md). Amounts are integer cents, rates integer thousandths
 * (`lib/rate.ts`, DECIMAL(13,3) in the engine), and every rounding is half up on integers, the same rules the engine uses (`modules/ob/Time/time.utils.ts`):
 * hours = round(minutes / 60, 2), billable amount = round(hours × rate, 2), labor cost = round(minutes × cost / 60, 2).
 */
import type { ComboOption } from '@/components/ui/combobox';
import type { Can } from '@/lib/permissions';
import type { Customer, Employee, Item, Project, ProjectStatus, TimeStatus, WorkerType } from '@/data/types';
import type { Mills } from '@/lib/rate';

export const MAX_MINUTES = 1440;

/** Integer division rounded half up (non-negative operands). */
export function divHalfUp(n: number, d: number): number {
  return Math.floor((2 * n + d) / (2 * d));
}

/**
 * Minutes from a duration typed by the user: `7:30`, `7.5`, `7`, `7h 30m`, `45m`. Blank is 0. Returns null
 * when it can't be read. Decimal hours round to the nearest minute.
 */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (s === '') return 0;
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const hm = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m)?$/.exec(s);
  if (hm && (hm[1] || hm[2])) {
    return Math.round(Number(hm[1] ?? 0) * 60) + Number(hm[2] ?? 0);
  }
  const dec = /^(\d*)(?:\.(\d+))?$/.exec(s);
  if (dec && (dec[1] || dec[2])) {
    // Exact: hours × 60 from the digits, never a float product.
    const whole = Number(dec[1] || '0');
    const frac = dec[2] ?? '';
    const scale = 10 ** frac.length;
    return whole * 60 + divHalfUp(Number(frac || '0') * 60, scale);
  }
  return null;
}

/** `h:mm`, e.g. 450 → "7:30". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  return `${h}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Minutes from `HH:MM` clock text; null when it isn't a time of day. */
export function parseClock(value: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Worked minutes for start/end/break (same day, end after start); null when invalid. */
export function minutesFromClock(start: string, end: string, breakText: string): number | null {
  const s = parseClock(start);
  const e = parseClock(end);
  const brk = breakText.trim() === '' ? 0 : parseDuration(breakText);
  if (s === null || e === null || brk === null || e <= s) return null;
  const minutes = e - s - brk;
  return minutes >= 1 ? minutes : null;
}

/** Billable hours in hundredths, e.g. 20 min → 33 (0.33 h). */
export const billableHoursCenti = (minutes: number): number => divHalfUp(minutes * 100, 60);

const divHalfUpBig = (n: bigint, d: bigint): number => Number((n * 2n + d) / (2n * d));

/** Billable amount in cents for a rate per hour in thousandths (BigInt: rate × hours can pass 2^53). */
export const billableAmountCents = (minutes: number, rateMills: number): number =>
  divHalfUpBig(BigInt(billableHoursCenti(minutes)) * BigInt(rateMills), 1000n);

/** Labor cost in cents for a cost rate per hour in thousandths. */
export const laborCostCents = (minutes: number, costRateMills: number): number =>
  divHalfUpBig(BigInt(minutes) * BigInt(costRateMills), 600n);

/**
 * The rate to prefill on billable time, in thousandths, following the engine's precedence (employee default bill
 * rate, then the service's sell price). null means leave the field blank: either nothing applies, or the employee's
 * rate is hidden from this role (`defaultBillRate` undefined). A blank rate is sent as null and the engine fills it.
 * The service price is used only at full precision (`salesPriceMills`): the cents `salesPrice` may be a rounded
 * 3-decimal price (12.345 → 12.35), so without it the field stays blank and the engine applies its own sell price.
 */
export function defaultBillRate(
  workerType: WorkerType | undefined,
  employee: Pick<Employee, 'defaultBillRate'> | undefined,
  item: Partial<Pick<Item, 'salesPrice' | 'salesPriceMills'>> | undefined,
): Mills | null {
  const itemRate = item?.salesPriceMills ?? null;
  if (workerType !== 'employee') return itemRate;
  if (!employee || employee.defaultBillRate === undefined) return null;
  return employee.defaultBillRate ?? itemRate;
}

/** Hundredths of an hour as text, e.g. 750 → "7.50". */
export const formatHoursCenti = (centi: number): string =>
  `${Math.floor(centi / 100)}.${String(centi % 100).padStart(2, '0')}`;

/* ---------------------------- customer / project ---------------------------- */

/** Customer/Project combobox values: `c:<customer id>` or `p:<project id>`. */
export function encodeCustomerProject(customerId: string | null, projectId: string | null): string {
  if (projectId) return `p:${projectId}`;
  return customerId ? `c:${customerId}` : '';
}

export function decodeCustomerProject(
  value: string,
  projects: Pick<Project, 'id' | 'customerId'>[],
): { customerId: string | null; projectId: string | null } {
  if (value.startsWith('p:')) {
    const id = value.slice(2);
    return { customerId: projects.find((p) => p.id === id)?.customerId ?? null, projectId: id };
  }
  if (value.startsWith('c:')) return { customerId: value.slice(2), projectId: null };
  return { customerId: null, projectId: null };
}

/**
 * Each active customer, followed by its projects that can take new time (not canceled). `keepProjectId` keeps a
 * canceled project the entry already carries.
 */
export function customerProjectOptions(
  customers: Pick<Customer, 'id' | 'displayName' | 'active'>[],
  projects: Pick<Project, 'id' | 'name' | 'customerId' | 'status'>[],
  keepProjectId: string | null = null,
): ComboOption[] {
  const out: ComboOption[] = [];
  for (const c of customers) {
    if (!c.active) continue;
    out.push({ value: `c:${c.id}`, label: c.displayName });
    for (const p of projects) {
      if (p.customerId !== c.id) continue;
      if (p.status === 'canceled' && p.id !== keepProjectId) continue;
      out.push({ value: `p:${p.id}`, label: `${c.displayName} : ${p.name}`, sub: 'Project' });
    }
  }
  return out;
}

/* --------------------------------- labels --------------------------------- */

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  in_progress: 'In progress',
  completed: 'Completed',
  canceled: 'Canceled',
};

export const TIME_STATUS_LABEL: Record<TimeStatus, string> = {
  not_billable: 'Not billable',
  unbilled: 'Unbilled',
  billed: 'Billed',
};

/** Status moves the engine allows (`projects.utils.ts` TRANSITIONS). */
export const PROJECT_TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  in_progress: ['completed', 'canceled'],
  completed: ['in_progress', 'canceled'],
  canceled: ['in_progress'],
};

/* -------------------------------- abilities -------------------------------- */

export interface ProjectAbilities {
  view: boolean;
  create: boolean;
  edit: boolean;
  remove: boolean;
  /** Cost rates, labor cost, costs and profit. */
  viewCosts: boolean;
  /** The project's ledger lines (needs the general ledger report too). */
  viewTransactions: boolean;
  timeView: boolean;
  timeCreate: boolean;
  timeEdit: boolean;
  timeDelete: boolean;
  manageEmployees: boolean;
}

/** The engine's subject and action names (`modules/ob/Projects/projects.abilities.ts`). */
export function projectAbilities(can: Can): ProjectAbilities {
  return {
    view: can('Project', 'View'),
    create: can('Project', 'Create'),
    edit: can('Project', 'Edit'),
    remove: can('Project', 'Delete'),
    viewCosts: can('Project', 'view-costs'),
    viewTransactions: can('Project', 'View') && can('Report', 'read-general-ledger'),
    timeView: can('TimeActivity', 'View'),
    timeCreate: can('TimeActivity', 'Create'),
    timeEdit: can('TimeActivity', 'Edit'),
    timeDelete: can('TimeActivity', 'Delete'),
    manageEmployees: can('Employee', 'manage-employees'),
  };
}

/** Margin text, e.g. 12.5 → "12.5%"; "–" when there is no income. */
export const formatMargin = (m: number | null | undefined): string =>
  m === null || m === undefined ? '–' : `${m.toFixed(1)}%`;
