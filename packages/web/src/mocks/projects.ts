/** Sample-data projects, employees and time (invented names, kept in memory, never sent anywhere). */
import type { DataSource } from '@/data/source';
import type {
  CostRate,
  Employee,
  Project,
  ProjectFigures,
  ProjectSummary,
  TimeActivity,
  TimeActivityInput,
  TimesheetRow,
  WorkerType,
} from '@/data/types';
import { ApiError } from '@/lib/api/errors';
import { addDays, fromIso, todayIso } from '@/lib/dates';
import {
  billableAmountCents,
  billableHoursCenti,
  laborCostCents,
  minutesFromClock,
} from '@/features/time/time-logic';
import { CUSTOMERS } from './fixtures/customers';
import { VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 60): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

/** Days from this week's Sunday, so the sample week always has time in it. */
const weekDay = (offset: number) => {
  const today = todayIso();
  const dow = fromIso(today).getDay();
  return addDays(today, -dow + offset);
};

const customerName = (id: string) => CUSTOMERS.find((c) => c.id === id)?.displayName ?? '';

const seedProjects = (): Project[] => [
  {
    id: 'pr1',
    name: 'Spring gala setup',
    customerId: 'c02',
    customerName: customerName('c02'),
    status: 'in_progress',
    startDate: weekDay(-14),
    endDate: weekDay(30),
    description: 'Tents, linens and the setup crew for the spring gala.',
    costEstimate: 450_000,
  },
  {
    id: 'pr2',
    name: 'Graduation tent',
    customerId: 'c05',
    customerName: customerName('c05'),
    status: 'in_progress',
    startDate: weekDay(-3),
    endDate: null,
    description: '',
    costEstimate: null,
  },
  {
    id: 'pr3',
    name: 'Reunion weekend',
    customerId: 'c01',
    customerName: customerName('c01'),
    status: 'completed',
    startDate: weekDay(-60),
    endDate: weekDay(-45),
    description: '',
    costEstimate: 120_000,
  },
];

/** Income and costs already in the books per project (sample invoices and bills). */
const BOOKS: Record<string, { income: number; costsInBooks: number }> = {
  pr1: { income: 612_000, costsInBooks: 185_000 },
  pr2: { income: 0, costsInBooks: 0 },
  pr3: { income: 184_250, costsInBooks: 96_500 },
};

const seedEmployees = (): Employee[] => [
  {
    id: 'e1',
    displayName: 'Sam Ortiz',
    firstName: 'Sam',
    lastName: 'Ortiz',
    email: 'sam.ortiz@example.com',
    phone: '(555) 410-2231',
    active: true,
    defaultBillRate: 65_000,
    notes: '',
  },
  {
    id: 'e2',
    displayName: 'Riley Brooks',
    firstName: 'Riley',
    lastName: 'Brooks',
    email: '',
    phone: '',
    active: true,
    defaultBillRate: 55_000,
    notes: '',
  },
];

const seedRates = (): Map<string, CostRate[]> =>
  new Map([
    ['employee:e1', [{ costRate: 28_000, effectiveFrom: '2026-01-01' }]],
    ['employee:e2', [{ costRate: 24_000, effectiveFrom: '2026-01-01' }]],
  ]);

interface MockTime extends TimeActivity {
  costRate: number | null;
  groupId: string | null;
}

let projects = seedProjects();
let employees = seedEmployees();
let rates = seedRates();
let times: MockTime[] = [];
let seq = 200;

function costRateOn(workerType: WorkerType, workerId: string, date: string): number | null {
  if (workerType !== 'employee') return null;
  const rows = (rates.get(`employee:${workerId}`) ?? [])
    .filter((r) => r.effectiveFrom <= date)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return rows[0]?.costRate ?? null;
}

function build(id: string, input: TimeActivityInput, prev?: MockTime): MockTime {
  const clock = Boolean(input.startTime || input.endTime);
  const minutes = clock
    ? minutesFromClock(input.startTime ?? '', input.endTime ?? '', String(input.breakMinutes ?? 0))
    : (input.minutes ?? 0);
  if (!minutes || minutes < 1 || minutes > 1440)
    throw new ApiError('Enter a time between 1 minute and 24 hours.', 400);
  // Engine precedence for a blank rate: the saved rate on edit, else the employee's default bill rate.
  const billRate = input.billable
    ? (input.billRate ??
      prev?.billRate ??
      (input.workerType === 'employee'
        ? (employees.find((e) => e.id === input.workerId)?.defaultBillRate ?? null)
        : null))
    : null;
  if (input.billable && billRate === null) throw new ApiError('Enter a rate for billable time.', 400);
  const project = input.projectId ? projects.find((p) => p.id === input.projectId) : undefined;
  const costRate = costRateOn(input.workerType, input.workerId, input.date);
  return {
    id,
    workerType: input.workerType,
    workerId: input.workerId,
    date: input.date,
    customerId: project?.customerId ?? input.customerId,
    projectId: input.projectId,
    itemId: input.itemId,
    description: input.description.trim(),
    minutes,
    startTime: clock ? (input.startTime ?? null) : null,
    endTime: clock ? (input.endTime ?? null) : null,
    breakMinutes: clock ? (input.breakMinutes ?? null) : null,
    billable: input.billable,
    billRate,
    billableAmount: billRate === null ? 0 : billableAmountCents(minutes, billRate),
    laborCost: costRate === null ? 0 : laborCostCents(minutes, costRate),
    costRate,
    status: input.billable ? (prev?.status === 'billed' ? 'billed' : 'unbilled') : 'not_billable',
    invoiceId: prev?.invoiceId ?? null,
    groupId: prev?.groupId ?? null,
  };
}

const seedTimes = (): MockTime[] => {
  const t = (
    id: string,
    input: Partial<TimeActivityInput> & Pick<TimeActivityInput, 'workerId' | 'date' | 'minutes'>,
    extra: Partial<MockTime> = {},
  ) => ({
    ...build(id, {
      workerType: 'employee',
      customerId: 'c02',
      projectId: 'pr1',
      itemId: 'i2',
      billable: true,
      billRate: 65_000,
      description: 'Tent setup',
      ...input,
    }),
    ...extra,
  });
  return [
    t('t1', { workerId: 'e1', date: weekDay(1), minutes: 450 }, { groupId: 'g1' }),
    t('t2', { workerId: 'e1', date: weekDay(2), minutes: 480 }, { groupId: 'g1' }),
    t(
      't3',
      { workerId: 'e2', date: weekDay(-6), minutes: 240, billRate: 55_000 },
      {
        status: 'billed',
        invoiceId: '1041',
      },
    ),
    t('t4', {
      workerId: 'e2',
      date: weekDay(-2),
      minutes: 90,
      customerId: 'c05',
      projectId: 'pr2',
      billable: false,
      billRate: null,
      description: 'Site walk-through',
    }),
  ];
};
times = seedTimes();

export function resetProjectsMock(): void {
  projects = seedProjects();
  employees = seedEmployees();
  rates = seedRates();
  times = seedTimes();
  seq = 200;
}

const strip = ({ costRate: _c, groupId: _g, ...t }: MockTime): TimeActivity => t;

function figures(projectId: string | null): Required<ProjectFigures> & { unbilled: number; minutes: number } {
  const books = (projectId && BOOKS[projectId]) || { income: 0, costsInBooks: 0 };
  const mine = times.filter((t) => t.projectId === projectId);
  const laborCost = mine.reduce((s, t) => s + (t.laborCost ?? 0), 0);
  const totalCosts = books.costsInBooks + laborCost;
  const profit = books.income - totalCosts;
  return {
    income: books.income,
    costsInBooks: books.costsInBooks,
    laborCost,
    totalCosts,
    profit,
    marginPercent: books.income ? Math.round((profit * 10000) / books.income) / 100 : null,
    unbilled: mine.filter((t) => t.status === 'unbilled').reduce((s, t) => s + t.billableAmount, 0),
    minutes: mine.reduce((s, t) => s + t.minutes, 0),
  };
}

function weekDates(weekOf: string): string[] {
  const start = addDays(weekOf, -fromIso(weekOf).getDay()); // weeks start on Sunday (engine default)
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function findProject(id: string): Project {
  const p = projects.find((x) => x.id === id);
  if (!p) throw new ApiError('The project was not found.', 404);
  return p;
}

const workerTime = (workerType: WorkerType, workerId: string, dates: string[]) =>
  times.filter((t) => t.workerType === workerType && t.workerId === workerId && dates.includes(t.date));

export const projectsMock: Pick<
  DataSource,
  | 'projects'
  | 'project'
  | 'saveProject'
  | 'setProjectStatus'
  | 'deleteProject'
  | 'projectSummary'
  | 'projectTransactions'
  | 'projectProfitability'
  | 'projectSettings'
  | 'employees'
  | 'saveEmployee'
  | 'setEmployeeActive'
  | 'costRates'
  | 'saveCostRates'
  | 'timeActivities'
  | 'timeActivity'
  | 'saveTimeActivity'
  | 'deleteTimeActivity'
  | 'timesheet'
  | 'saveTimesheet'
  | 'projectTimeReport'
> = {
  projects: (opts = {}) =>
    latency(
      projects
        .filter((p) => !opts.customerId || p.customerId === opts.customerId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    ),
  project: async (id) => latency(findProject(id)),
  saveProject: async (id, input) => {
    const name = input.name.trim();
    if (!name) throw new ApiError('Enter a project name.', 400);
    if (!input.customerId) throw new ApiError('A project needs an active customer.', 400);
    if (projects.some((p) => p.id !== id && p.customerId === input.customerId && p.name === name))
      throw new ApiError('This customer already has a project with that name.', 400);
    if (input.startDate && input.endDate && input.endDate < input.startDate)
      throw new ApiError('The end date must be on or after the start date.', 400);
    const pid = id ?? `pr${++seq}`;
    const prev = id ? findProject(id) : undefined;
    const next: Project = {
      id: pid,
      name,
      customerId: input.customerId,
      customerName: customerName(input.customerId),
      status: prev?.status ?? 'in_progress',
      startDate: input.startDate,
      endDate: input.endDate,
      description: input.description.trim(),
      costEstimate: input.costEstimate,
    };
    projects = prev ? projects.map((p) => (p.id === pid ? next : p)) : [...projects, next];
    return latency({ id: pid });
  },
  setProjectStatus: async (id, status) => {
    findProject(id);
    projects = projects.map((p) => (p.id === id ? { ...p, status } : p));
    return latency(undefined);
  },
  deleteProject: async (id) => {
    findProject(id);
    if (BOOKS[id]?.income || times.some((t) => t.projectId === id))
      throw new ApiError('The project has transactions or time. Set it to Canceled instead.', 400);
    projects = projects.filter((p) => p.id !== id);
    return latency(undefined);
  },
  projectSummary: async (id): Promise<ProjectSummary> => {
    findProject(id);
    const f = figures(id);
    return latency({
      income: f.income,
      costsInBooks: f.costsInBooks,
      laborCost: f.laborCost,
      totalCosts: f.totalCosts,
      profit: f.profit,
      marginPercent: f.marginPercent,
      unbilledTimeAmount: f.unbilled,
      hours: billableHoursCenti(f.minutes) / 100,
    });
  },
  projectTransactions: async (id) => {
    const p = findProject(id);
    const books = BOOKS[id];
    const rows = books?.income
      ? [
          {
            id: `${id}-inv`,
            kind: 'data' as const,
            cells: {
              date: p.startDate ?? todayIso(),
              type: 'Invoice',
              number: '1041',
              name: p.customerName,
              memo: '',
              account: 'Rental income',
              amount: books.income / 100,
            },
          },
          {
            id: `${id}-bill`,
            kind: 'data' as const,
            cells: {
              date: p.startDate ?? todayIso(),
              type: 'Bill',
              number: 'B-77',
              name: 'Lakeside Linen Supply',
              memo: 'Linens',
              account: 'Cost of goods sold',
              amount: books.costsInBooks / 100,
            },
          },
        ]
      : [];
    return latency({
      title: 'Transaction List',
      sample: true,
      columns: [
        { key: 'date', label: 'Date', type: 'date' as const },
        { key: 'type', label: 'Transaction type', type: 'text' as const },
        { key: 'number', label: 'No.', type: 'text' as const },
        { key: 'name', label: 'Name', type: 'text' as const },
        { key: 'memo', label: 'Memo/Description', type: 'text' as const },
        { key: 'account', label: 'Account', type: 'text' as const },
        { key: 'amount', label: 'Amount', type: 'money' as const },
      ],
      rows,
    });
  },
  projectProfitability: async () => {
    const rows = projects.map((p) => {
      const { unbilled: _u, minutes: _m, ...f } = figures(p.id);
      return { projectId: p.id, name: p.name, customerName: p.customerName, status: p.status, ...f };
    });
    const sum = (k: 'income' | 'costsInBooks' | 'laborCost' | 'totalCosts' | 'profit') =>
      rows.reduce((s, r) => s + r[k], 0);
    const income = sum('income');
    const profit = sum('profit');
    return latency({
      rows,
      totals: {
        income,
        costsInBooks: sum('costsInBooks'),
        laborCost: sum('laborCost'),
        totalCosts: sum('totalCosts'),
        profit,
        marginPercent: income ? Math.round((profit * 10000) / income) / 100 : null,
      },
    });
  },
  projectSettings: () => latency({ projectsEnabled: true, timeBillableByDefault: false, weekStart: 0 }),

  employees: () => latency([...employees].sort((a, b) => a.displayName.localeCompare(b.displayName))),
  saveEmployee: async (id, input) => {
    const displayName = input.displayName.trim();
    if (!displayName) throw new ApiError('Enter a display name.', 400);
    if (employees.some((e) => e.id !== id && e.displayName === displayName))
      throw new ApiError('Another employee already uses that display name.', 400);
    const eid = id ?? `e${++seq}`;
    const next: Employee = { ...input, displayName, id: eid, active: true };
    employees = id
      ? employees.map((e) => (e.id === id ? { ...next, active: e.active } : e))
      : [...employees, next];
    return latency({ id: eid });
  },
  setEmployeeActive: async (id, active) => {
    employees = employees.map((e) => (e.id === id ? { ...e, active } : e));
    return latency(undefined);
  },
  costRates: (workerType, workerId) => latency(rates.get(`${workerType}:${workerId}`) ?? []),
  saveCostRates: async (workerType, workerId, list) => {
    if (workerType !== 'employee')
      throw new ApiError(
        'Cost rates apply to employees. Vendor costs reach projects through their bills and expenses.',
        400,
      );
    if (new Set(list.map((r) => r.effectiveFrom)).size !== list.length)
      throw new ApiError('Two cost rates start on the same date.', 400);
    rates.set(
      `${workerType}:${workerId}`,
      [...list].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)),
    );
    return latency(undefined);
  },

  timeActivities: async (query = {}) => {
    const rows = times
      .filter(
        (t) =>
          (!query.from || t.date >= query.from) &&
          (!query.to || t.date <= query.to) &&
          (!query.workerType || t.workerType === query.workerType) &&
          (!query.workerId || t.workerId === query.workerId) &&
          (!query.customerId || t.customerId === query.customerId) &&
          (!query.projectId || t.projectId === query.projectId) &&
          (query.billable === undefined || t.billable === query.billable) &&
          (!query.status || t.status === query.status),
      )
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
      .map(strip);
    return latency({ rows, total: rows.length });
  },
  timeActivity: async (id) => {
    const t = times.find((x) => x.id === id);
    if (!t) throw new ApiError('The time activity was not found.', 404);
    return latency(strip(t));
  },
  saveTimeActivity: async (id, input) => {
    const prev = id ? times.find((t) => t.id === id) : undefined;
    if (id && !prev) throw new ApiError('The time activity was not found.', 404);
    const tid = id ?? `t${++seq}`;
    const next = build(tid, input, prev);
    if (prev?.status === 'billed' && (next.minutes !== prev.minutes || next.billRate !== prev.billRate))
      throw new ApiError('This time is on an invoice. Only its description can change.', 400);
    times = prev ? times.map((t) => (t.id === tid ? next : t)) : [...times, next];
    return latency({ id: tid });
  },
  deleteTimeActivity: async (id) => {
    const t = times.find((x) => x.id === id);
    if (t?.status === 'billed') throw new ApiError('This time is on an invoice and can’t be deleted.', 400);
    times = times.filter((x) => x.id !== id);
    return latency(undefined);
  },
  timesheet: async (workerType, workerId, weekOf) => {
    const dates = weekDates(weekOf);
    const rows = new Map<string, TimesheetRow>();
    for (const t of workerTime(workerType, workerId, dates).sort((a, b) => a.id.localeCompare(b.id))) {
      const key = [
        t.groupId ?? `single:${t.id}`,
        t.customerId,
        t.projectId,
        t.itemId,
        t.billable,
        t.billRate,
        t.description,
      ].join('|');
      const row = rows.get(key) ?? {
        customerId: t.customerId,
        projectId: t.projectId,
        itemId: t.itemId,
        billable: t.billable,
        billRate: t.billRate,
        description: t.description,
        cells: [],
      };
      row.cells.push({ id: t.id, date: t.date, minutes: t.minutes, status: t.status });
      rows.set(key, row);
    }
    return latency({ workerType, workerId, weekDates: dates, rows: [...rows.values()] });
  },
  saveTimesheet: async (input) => {
    const dates = weekDates(input.weekOf);
    const existing = workerTime(input.workerType, input.workerId, dates);
    const seen = new Set<string>();
    let next = [...times];
    for (const row of input.rows) {
      const groupId = `g${++seq}`;
      for (const c of row.cells) {
        const attrs: TimeActivityInput = {
          workerType: input.workerType,
          workerId: input.workerId,
          date: c.date,
          customerId: row.customerId,
          projectId: row.projectId,
          itemId: row.itemId,
          billable: row.billable,
          billRate: row.billRate,
          description: row.description,
          minutes: c.minutes,
        };
        if (c.id) {
          seen.add(c.id);
          const prev = existing.find((t) => t.id === c.id);
          if (!prev) throw new ApiError('A timesheet entry was not found.', 400);
          if (c.minutes === 0) {
            if (prev.status === 'billed')
              throw new ApiError('This time is on an invoice and can’t be deleted.', 400);
            next = next.filter((t) => t.id !== c.id);
          } else next = next.map((t) => (t.id === c.id ? build(c.id!, attrs, prev) : t));
        } else if (c.minutes > 0) {
          next.push({ ...build(`t${++seq}`, attrs), groupId });
        }
      }
    }
    const dropped = existing.filter((t) => !seen.has(t.id) && t.status !== 'billed').map((t) => t.id);
    times = next.filter((t) => !dropped.includes(t.id));
    return latency(undefined);
  },
  projectTimeReport: async (projectId) => {
    const mine = times.filter((t) => t.projectId === projectId);
    const p = findProject(projectId);
    const workerName = (t: MockTime) =>
      t.workerType === 'employee'
        ? (employees.find((e) => e.id === t.workerId)?.displayName ?? '')
        : (VENDORS.find((v) => v.id === t.workerId)?.displayName ?? '');
    const groups = new Map<string, MockTime[]>();
    for (const t of mine)
      groups.set(`${t.workerType}:${t.workerId}`, [
        ...(groups.get(`${t.workerType}:${t.workerId}`) ?? []),
        t,
      ]);
    return latency(
      [...groups.entries()].map(([key, list]) => ({
        key,
        name: workerName(list[0]!),
        minutes: list.reduce((s, t) => s + t.minutes, 0),
        amount: list.reduce((s, t) => s + t.billableAmount, 0),
        rows: list.map((t) => ({
          id: t.id,
          date: t.date,
          workerName: workerName(t),
          customerName: p.customerName,
          projectName: p.name,
          itemName: t.itemId === 'i2' ? 'Event setup labor' : '',
          description: t.description,
          minutes: t.minutes,
          billable: t.billable,
          amount: t.billableAmount,
          status: t.status,
        })),
      })),
    );
  },
};
