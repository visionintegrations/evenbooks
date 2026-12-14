/**
 * M7.2 projects, time and labor cost on the engine (`/api/ob/projects`, `/api/ob/employees`, `/api/ob/cost-rates`,
 * `/api/ob/time-activities`, `/api/ob/timesheets`, `/api/ob/project-reports/*`; design/m7-projects-time-web.md).
 * The wire is snake_case; `request` camelises responses and the engine accepts camelCase bodies. Amounts arrive as
 * decimal numbers and go through `toCents` / `centsToNumber`. Hourly rates are DECIMAL(13,3) and go through
 * `toMills` / `millsToNumber`, so a rate is never rounded to cents on the way back.
 * Report endpoints get no `basis`: the engine then uses the company's accounting basis.
 */
import { centsToNumber, toCents } from '@/lib/api/normalize';
import { millsToNumber, toMills, type Mills } from '@/lib/rate';
import { mapObReport, type ObRawReport, type ReportTable } from '@/features/reports/report-model';
import type {
  CostRate,
  Employee,
  EmployeeInput,
  Project,
  ProjectInput,
  ProjectProfitability,
  ProjectProfitRow,
  ProjectSettings,
  ProjectStatus,
  ProjectSummary,
  TimeActivity,
  TimeActivityInput,
  TimeActivityList,
  TimeActivityQuery,
  TimeReportGroup,
  Timesheet,
  TimesheetInput,
  WorkerType,
} from '../types';
import { request } from './http';

type Num = number | string | null | undefined;
type Id = number | string | null | undefined;

const sid = (v: Id) => (v === null || v === undefined ? null : String(v));
const money = (v: Num) => (v === null || v === undefined ? null : toCents(v));
const optMoney = (v: Num) => (v === undefined ? undefined : toCents(v ?? 0));
const amount = (c: number | null) => (c === null ? null : centsToNumber(c));
const rate = (m: Mills | null | undefined) => (m === null || m === undefined ? null : millsToNumber(m));

interface RawProject {
  id: number;
  name: string;
  customerId: number;
  customerName?: string | null;
  status?: ProjectStatus | null;
  startDate?: string | null;
  endDate?: string | null;
  description?: string | null;
  costEstimate?: Num;
}

export function mapProject(p: RawProject): Project {
  return {
    id: String(p.id),
    name: p.name,
    customerId: String(p.customerId),
    customerName: p.customerName ?? '',
    status: p.status ?? 'in_progress',
    startDate: p.startDate ?? null,
    endDate: p.endDate ?? null,
    description: p.description ?? '',
    costEstimate: money(p.costEstimate),
  };
}

const projectBody = (i: ProjectInput) => ({
  name: i.name.trim(),
  customerId: Number(i.customerId),
  startDate: i.startDate || null,
  endDate: i.endDate || null,
  description: i.description.trim() || null,
  costEstimate: amount(i.costEstimate),
});

export async function listProjects(opts: { customerId?: string } = {}): Promise<Project[]> {
  const res = await request<{ data: RawProject[] }>('GET', '/api/ob/projects', {
    query: { status: 'all', customer_id: opts.customerId },
  });
  return res.data.map(mapProject);
}

export async function getProject(id: string): Promise<Project> {
  return mapProject(await request<RawProject>('GET', '/api/ob/projects/{id}', { path: { id } }));
}

export async function saveProject(id: string | null, input: ProjectInput): Promise<{ id: string }> {
  const body = projectBody(input);
  const saved = id
    ? await request<RawProject>('PUT', '/api/ob/projects/{id}', { path: { id }, body })
    : await request<RawProject>('POST', '/api/ob/projects', { body });
  return { id: String(saved.id) };
}

export async function setProjectStatus(id: string, status: ProjectStatus): Promise<void> {
  await request('POST', '/api/ob/projects/{id}/status', { path: { id }, body: { status } });
}

export async function deleteProject(id: string): Promise<void> {
  await request('DELETE', '/api/ob/projects/{id}', { path: { id } });
}

interface RawFigures {
  income: Num;
  costsInBooks?: Num;
  laborCost?: Num;
  totalCosts?: Num;
  profit?: Num;
  marginPercent?: number | string | null;
}

const margin = (v: RawFigures['marginPercent']) =>
  v === null || v === undefined || v === '' ? null : Number(v);

function figures(r: RawFigures) {
  const out: Omit<ProjectSummary, 'unbilledTimeAmount' | 'hours'> = { income: toCents(r.income ?? 0) };
  // The engine leaves the cost fields out when the role can't view costs.
  if (r.costsInBooks !== undefined) {
    out.costsInBooks = optMoney(r.costsInBooks);
    out.laborCost = optMoney(r.laborCost);
    out.totalCosts = optMoney(r.totalCosts);
    out.profit = optMoney(r.profit);
    out.marginPercent = margin(r.marginPercent);
  }
  return out;
}

export async function getProjectSummary(id: string): Promise<ProjectSummary> {
  const r = await request<RawFigures & { unbilledTimeAmount: Num; hours: Num }>(
    'GET',
    '/api/ob/projects/{id}/summary',
    { path: { id } },
  );
  return {
    ...figures(r),
    unbilledTimeAmount: toCents(r.unbilledTimeAmount ?? 0),
    hours: Number(r.hours ?? 0),
  };
}

export async function getProjectTransactions(id: string): Promise<ReportTable> {
  const raw = await request<ObRawReport>('GET', '/api/ob/projects/{id}/transactions', {
    path: { id },
  });
  return mapObReport(raw);
}

interface RawProfitRow extends RawFigures {
  projectId: number;
  name: string;
  customerName?: string | null;
  status?: ProjectStatus | null;
}

const fullFigures = (r: RawFigures) => ({
  income: toCents(r.income ?? 0),
  costsInBooks: toCents(r.costsInBooks ?? 0),
  laborCost: toCents(r.laborCost ?? 0),
  totalCosts: toCents(r.totalCosts ?? 0),
  profit: toCents(r.profit ?? 0),
  marginPercent: margin(r.marginPercent),
});

export async function getProjectProfitability(): Promise<ProjectProfitability> {
  const r = await request<{ rows: RawProfitRow[]; totals: RawFigures }>(
    'GET',
    '/api/ob/project-reports/project-profitability',
    { query: { status: 'all' } },
  );
  return {
    rows: r.rows.map((x): ProjectProfitRow => ({
      projectId: String(x.projectId),
      name: x.name,
      customerName: x.customerName ?? '',
      status: x.status ?? 'in_progress',
      ...fullFigures(x),
    })),
    totals: fullFigures(r.totals),
  };
}

export async function getProjectSettings(): Promise<ProjectSettings> {
  const r = await request<ProjectSettings>('GET', '/api/ob/projects/settings');
  return {
    projectsEnabled: r.projectsEnabled !== false,
    timeBillableByDefault: Boolean(r.timeBillableByDefault),
    weekStart: Number(r.weekStart ?? 0),
  };
}

/* -------------------------------- employees ------------------------------- */

interface RawEmployee {
  id: number;
  displayName: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  active: boolean;
  defaultBillRate?: Num;
  notes?: string | null;
}

export const mapEmployee = (e: RawEmployee): Employee => ({
  id: String(e.id),
  displayName: e.displayName,
  firstName: e.firstName ?? '',
  lastName: e.lastName ?? '',
  email: e.email ?? '',
  phone: e.phone ?? '',
  active: Boolean(e.active),
  // Absent (not null) when the role may view time but not manage employees: keep it undefined so the time
  // forms leave the rate blank and the engine applies its own default.
  ...(e.defaultBillRate !== undefined ? { defaultBillRate: toMills(e.defaultBillRate) } : {}),
  notes: e.notes ?? '',
});

export async function listEmployees(): Promise<Employee[]> {
  const res = await request<{ data: RawEmployee[] }>('GET', '/api/ob/employees', {
    query: { status: 'all' },
  });
  return res.data.map(mapEmployee);
}

export async function saveEmployee(id: string | null, input: EmployeeInput): Promise<{ id: string }> {
  const blank = (s: string) => s.trim() || null;
  const body = {
    displayName: input.displayName.trim(),
    firstName: blank(input.firstName),
    lastName: blank(input.lastName),
    email: blank(input.email),
    phone: blank(input.phone),
    defaultBillRate: rate(input.defaultBillRate),
    notes: blank(input.notes),
  };
  const saved = id
    ? await request<RawEmployee>('PUT', '/api/ob/employees/{id}', { path: { id }, body })
    : await request<RawEmployee>('POST', '/api/ob/employees', { body });
  return { id: String(saved.id) };
}

export async function setEmployeeActive(id: string, active: boolean): Promise<void> {
  await request('POST', active ? '/api/ob/employees/{id}/reactivate' : '/api/ob/employees/{id}/deactivate', {
    path: { id },
  });
}

export async function getCostRates(workerType: WorkerType, workerId: string): Promise<CostRate[]> {
  const r = await request<{ rates: { costRate: Num; effectiveFrom: string }[] }>(
    'GET',
    '/api/ob/cost-rates/{workerType}/{workerId}',
    { path: { workerType, workerId } },
  );
  return r.rates.map((x) => ({ costRate: toMills(x.costRate) ?? 0, effectiveFrom: x.effectiveFrom }));
}

export async function saveCostRates(
  workerType: WorkerType,
  workerId: string,
  rates: CostRate[],
): Promise<void> {
  await request('PUT', '/api/ob/cost-rates/{workerType}/{workerId}', {
    path: { workerType, workerId },
    body: {
      rates: rates.map((r) => ({ costRate: millsToNumber(r.costRate), effectiveFrom: r.effectiveFrom })),
    },
  });
}

/* ---------------------------------- time ---------------------------------- */

interface RawTime {
  id: number;
  workerType: WorkerType;
  workerId: number;
  date: string;
  customerId?: Id;
  projectId?: Id;
  itemId?: Id;
  description?: string | null;
  minutes: number;
  startTime?: string | null;
  endTime?: string | null;
  breakMinutes?: number | null;
  billable: boolean;
  billRate?: Num;
  billableAmount?: Num;
  laborCost?: Num;
  status: TimeActivity['status'];
  invoiceId?: Id;
}

export function mapTime(t: RawTime): TimeActivity {
  return {
    id: String(t.id),
    workerType: t.workerType,
    workerId: String(t.workerId),
    date: String(t.date).slice(0, 10),
    customerId: sid(t.customerId),
    projectId: sid(t.projectId),
    itemId: sid(t.itemId),
    description: t.description ?? '',
    minutes: t.minutes,
    startTime: t.startTime ?? null,
    endTime: t.endTime ?? null,
    breakMinutes: t.breakMinutes ?? null,
    billable: Boolean(t.billable),
    billRate: toMills(t.billRate),
    billableAmount: toCents(t.billableAmount ?? 0),
    ...(t.laborCost !== undefined ? { laborCost: toCents(t.laborCost ?? 0) } : {}),
    status: t.billable ? t.status : 'not_billable',
    invoiceId: sid(t.invoiceId),
  };
}

/** The engine's largest page, and how many pages one list reads before it stops (5,000 entries). */
export const TIME_PAGE_SIZE = 500;
export const TIME_MAX_PAGES = 10;

/**
 * Every time entry matching the filters, page by page up to `TIME_MAX_PAGES`. `total` is the engine's count, so a
 * screen can tell when `rows` is partial (`rows.length < total`) and not present its sums as complete.
 */
export async function listTimeActivities(query: TimeActivityQuery = {}): Promise<TimeActivityList> {
  const rows: TimeActivity[] = [];
  let total = 0;
  for (let page = 1; page <= TIME_MAX_PAGES; page++) {
    const res = await request<{ data: RawTime[]; pagination?: { total?: number | string } }>(
      'GET',
      '/api/ob/time-activities',
      {
        query: {
          from: query.from,
          to: query.to,
          worker_type: query.workerType,
          worker_id: query.workerId,
          customer_id: query.customerId,
          project_id: query.projectId,
          billable: query.billable,
          status: query.status,
          page,
          page_size: TIME_PAGE_SIZE,
        },
      },
    );
    rows.push(...res.data.map(mapTime));
    total = Number(res.pagination?.total ?? rows.length);
    if (res.data.length < TIME_PAGE_SIZE || rows.length >= total) break;
  }
  return { rows, total: Math.max(total, rows.length) };
}

export async function getTimeActivity(id: string): Promise<TimeActivity> {
  return mapTime(await request<RawTime>('GET', '/api/ob/time-activities/{id}', { path: { id } }));
}

export function timeBody(i: TimeActivityInput) {
  const clock = Boolean(i.startTime || i.endTime);
  return {
    workerType: i.workerType,
    workerId: Number(i.workerId),
    date: i.date,
    customerId: i.customerId ? Number(i.customerId) : null,
    projectId: i.projectId ? Number(i.projectId) : null,
    itemId: i.itemId ? Number(i.itemId) : null,
    billable: i.billable,
    billRate: i.billable ? rate(i.billRate) : null,
    description: i.description.trim() || null,
    ...(clock
      ? { startTime: i.startTime, endTime: i.endTime, breakMinutes: i.breakMinutes ?? null }
      : { minutes: i.minutes }),
  };
}

export async function saveTimeActivity(id: string | null, input: TimeActivityInput): Promise<{ id: string }> {
  const body = timeBody(input);
  const saved = id
    ? await request<RawTime>('PUT', '/api/ob/time-activities/{id}', { path: { id }, body })
    : await request<RawTime>('POST', '/api/ob/time-activities', { body });
  return { id: String(saved.id) };
}

export async function deleteTimeActivity(id: string): Promise<void> {
  await request('DELETE', '/api/ob/time-activities/{id}', { path: { id } });
}

interface RawTimesheet {
  workerType: WorkerType;
  workerId: number;
  weekDates: string[];
  rows: {
    customerId?: Id;
    projectId?: Id;
    itemId?: Id;
    billable: boolean;
    billRate?: Num;
    description?: string | null;
    cells: { id: number; date: string; minutes: number; status: TimeActivity['status'] }[];
  }[];
}

export async function getTimesheet(
  workerType: WorkerType,
  workerId: string,
  weekOf: string,
): Promise<Timesheet> {
  const r = await request<RawTimesheet>('GET', '/api/ob/timesheets', {
    query: { worker_type: workerType, worker_id: workerId, week_of: weekOf },
  });
  return {
    workerType: r.workerType,
    workerId: String(r.workerId),
    weekDates: r.weekDates,
    rows: r.rows.map((row) => ({
      customerId: sid(row.customerId),
      projectId: sid(row.projectId),
      itemId: sid(row.itemId),
      billable: Boolean(row.billable),
      billRate: toMills(row.billRate),
      description: row.description ?? '',
      cells: row.cells.map((c) => ({
        id: String(c.id),
        date: String(c.date).slice(0, 10),
        minutes: c.minutes,
        status: c.status,
      })),
    })),
  };
}

export async function saveTimesheet(input: TimesheetInput): Promise<void> {
  await request('PUT', '/api/ob/timesheets', {
    body: {
      workerType: input.workerType,
      workerId: Number(input.workerId),
      weekOf: input.weekOf,
      rows: input.rows.map((r) => ({
        customerId: r.customerId ? Number(r.customerId) : null,
        projectId: r.projectId ? Number(r.projectId) : null,
        itemId: r.itemId ? Number(r.itemId) : null,
        billable: r.billable,
        billRate: r.billable ? rate(r.billRate) : null,
        description: r.description || null,
        cells: r.cells.map((c) => ({
          ...(c.id ? { id: Number(c.id) } : {}),
          date: c.date,
          minutes: c.minutes,
        })),
      })),
    },
  });
}

interface RawTimeReport {
  groups: {
    key: string | number;
    name?: string | null;
    rows: (RawTime & {
      workerName?: string | null;
      customerName?: string | null;
      projectName?: string | null;
      itemName?: string | null;
      amount?: Num;
    })[];
    totals: { minutes: number; amount: Num };
  }[];
}

/** Time activities by employee detail, for one project. */
export async function getTimeReport(projectId: string): Promise<TimeReportGroup[]> {
  const r = await request<RawTimeReport>('GET', '/api/ob/project-reports/time-activities', {
    query: { group_by: 'worker', project_id: projectId },
  });
  return r.groups.map((g) => ({
    key: String(g.key),
    name: g.name ?? '',
    minutes: g.totals.minutes,
    amount: toCents(g.totals.amount ?? 0),
    rows: g.rows.map((t) => ({
      id: String(t.id),
      date: String(t.date).slice(0, 10),
      workerName: t.workerName ?? '',
      customerName: t.customerName ?? '',
      projectName: t.projectName ?? '',
      itemName: t.itemName ?? '',
      description: t.description ?? '',
      minutes: t.minutes,
      billable: Boolean(t.billable),
      amount: toCents(t.amount ?? 0),
      status: t.billable ? t.status : 'not_billable',
    })),
  }));
}
