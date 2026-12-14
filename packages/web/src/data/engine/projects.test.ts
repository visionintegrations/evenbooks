import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('projects and time on the engine', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists every project status and maps snake_case and money', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/projects'
        ? {
            body: {
              data: [
                {
                  id: 4,
                  name: 'Kitchen refit',
                  customer_id: 9,
                  customer_name: 'Maple Street Bakery',
                  status: 'completed',
                  start_date: '2026-03-01',
                  end_date: null,
                  description: null,
                  cost_estimate: 1500.5,
                },
              ],
            },
          }
        : undefined,
    );
    const list = await engineSource.projects();
    expect(calls[0]!.search).toBe('?status=all');
    expect(list).toEqual([
      {
        id: '4',
        name: 'Kitchen refit',
        customerId: '9',
        customerName: 'Maple Street Bakery',
        status: 'completed',
        startDate: '2026-03-01',
        endDate: null,
        description: '',
        costEstimate: 150050,
      },
    ]);
  });

  it('creates a project with a camelCase body and decimal money', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/projects' ? { body: { id: 12 } } : undefined,
    );
    const res = await engineSource.saveProject(null, {
      name: ' Patio ',
      customerId: '9',
      startDate: '2026-04-01',
      endDate: '',
      description: '',
      costEstimate: 250075,
    } as never);
    expect(res).toEqual({ id: '12' });
    expect(calls[0]!.body).toEqual({
      name: 'Patio',
      customerId: 9,
      startDate: '2026-04-01',
      endDate: null,
      description: null,
      costEstimate: 2500.75,
    });
  });

  it('keeps cost fields undefined when the summary omits them', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/projects/4/summary'
        ? { body: { project_id: 4, income: 600, unbilled_time_amount: 33.33, hours: 7.5 } }
        : undefined,
    );
    const s = await engineSource.projectSummary('4');
    expect(s).toEqual({ income: 60000, unbilledTimeAmount: 3333, hours: 7.5 });
    expect('laborCost' in s).toBe(false);
  });

  it('maps the full summary and the profitability report', async () => {
    stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/projects/4/summary')
        return {
          body: {
            income: 600,
            costs_in_books: 400,
            labor_cost: 225,
            total_costs: 625,
            profit: -25,
            margin_percent: -4.17,
            unbilled_time_amount: 0,
            hours: 7.5,
          },
        };
      if (p === 'GET /api/ob/project-reports/project-profitability')
        return {
          body: {
            rows: [
              {
                project_id: 4,
                name: 'Kitchen refit',
                customer_name: 'Maple Street Bakery',
                status: 'in_progress',
                income: 600,
                costs_in_books: 400,
                labor_cost: 225,
                total_costs: 625,
                profit: -25,
                margin_percent: -4.17,
              },
            ],
            no_project: null,
            totals: {
              income: 600,
              costs_in_books: 400,
              labor_cost: 225,
              total_costs: 625,
              profit: -25,
              margin_percent: null,
            },
          },
        };
      return undefined;
    });
    expect(await engineSource.projectSummary('4')).toMatchObject({
      costsInBooks: 40000,
      laborCost: 22500,
      totalCosts: 62500,
      profit: -2500,
      marginPercent: -4.17,
    });
    const r = await engineSource.projectProfitability();
    expect(r.rows[0]).toMatchObject({ projectId: '4', income: 60000, profit: -2500 });
    expect(r.totals.marginPercent).toBeNull();
  });

  it('sends time with snake_case filters and minutes or clock times', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/time-activities')
        return {
          body: {
            data: [
              {
                id: 7,
                worker_type: 'employee',
                worker_id: 2,
                date: '2026-12-14',
                customer_id: 9,
                project_id: 4,
                item_id: 3,
                description: null,
                minutes: 20,
                billable: true,
                bill_rate: 12.345,
                billable_amount: 33,
                labor_cost: 10,
                status: 'billed',
                invoice_id: 55,
              },
            ],
            pagination: { page: 1, page_size: 500, total: 1 },
          },
        };
      if (p === 'POST /api/ob/time-activities') return { body: { id: 8 } };
      return undefined;
    });
    const list = await engineSource.timeActivities({ projectId: '4', billable: true, status: 'billed' });
    expect(calls[0]!.search).toBe('?project_id=4&billable=true&status=billed&page=1&page_size=500');
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({
      id: '7',
      projectId: '4',
      billRate: 12_345,
      billableAmount: 3300,
      laborCost: 1000,
      status: 'billed',
      invoiceId: '55',
    });
    await engineSource.saveTimeActivity(null, {
      workerType: 'vendor',
      workerId: '3',
      date: '2026-12-14',
      customerId: '9',
      projectId: null,
      itemId: null,
      billable: false,
      billRate: 50_000,
      description: '',
      startTime: '08:00',
      endTime: '16:30',
      breakMinutes: 30,
    });
    expect(calls[1]!.body).toEqual({
      workerType: 'vendor',
      workerId: 3,
      date: '2026-12-14',
      customerId: 9,
      projectId: null,
      itemId: null,
      billable: false,
      billRate: null,
      description: null,
      startTime: '08:00',
      endTime: '16:30',
      breakMinutes: 30,
    });
  });

  it('loads and saves a weekly timesheet keeping cell ids', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/timesheets')
        return {
          body: {
            worker_type: 'employee',
            worker_id: 2,
            week_dates: ['2026-12-13'],
            rows: [
              {
                customer_id: 9,
                project_id: null,
                item_id: null,
                billable: true,
                bill_rate: 27.385,
                description: 'Cabinets',
                cells: [{ id: 100, date: '2026-12-13', minutes: 450, status: 'unbilled' }],
              },
            ],
          },
        };
      if (p === 'PUT /api/ob/timesheets') return { body: {} };
      return undefined;
    });
    const ts = await engineSource.timesheet('employee', '2', '2026-12-15');
    expect(calls[0]!.search).toBe('?worker_type=employee&worker_id=2&week_of=2026-12-15');
    expect(ts.rows[0]).toMatchObject({
      customerId: '9',
      billRate: 27_385,
      cells: [{ id: '100', minutes: 450 }],
    });
    await engineSource.saveTimesheet({
      workerType: 'employee',
      workerId: '2',
      weekOf: '2026-12-13',
      rows: [
        {
          customerId: '9',
          projectId: null,
          itemId: null,
          billable: true,
          billRate: 27_385,
          description: 'Cabinets',
          cells: [
            { id: '100', date: '2026-12-13', minutes: 0 },
            { id: null, date: '2026-12-14', minutes: 60 },
          ],
        },
      ],
    });
    expect(calls[1]!.body).toEqual({
      workerType: 'employee',
      workerId: 2,
      weekOf: '2026-12-13',
      rows: [
        {
          customerId: 9,
          projectId: null,
          itemId: null,
          billable: true,
          billRate: 27.385,
          description: 'Cabinets',
          cells: [
            { id: 100, date: '2026-12-13', minutes: 0 },
            { date: '2026-12-14', minutes: 60 },
          ],
        },
      ],
    });
  });

  it('reads and replaces employee cost rates; (de)activates employees', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/cost-rates/employee/2')
        return {
          body: {
            worker_type: 'employee',
            worker_id: 2,
            rates: [
              { cost_rate: 27.385, effective_from: '2026-01-01' },
              { cost_rate: '30.000', effective_from: '2026-07-01' },
            ],
          },
        };
      if (p === 'PUT /api/ob/cost-rates/employee/2') return { body: {} };
      if (p === 'POST /api/ob/employees/2/deactivate') return { body: {} };
      return undefined;
    });
    const rates = await engineSource.costRates('employee', '2');
    expect(rates).toEqual([
      { costRate: 27_385, effectiveFrom: '2026-01-01' },
      { costRate: 30_000, effectiveFrom: '2026-07-01' },
    ]);
    // Unchanged rows go back exactly as read (no rounding to cents).
    await engineSource.saveCostRates('employee', '2', rates);
    expect(calls[1]!.body).toEqual({
      rates: [
        { costRate: 27.385, effectiveFrom: '2026-01-01' },
        { costRate: 30, effectiveFrom: '2026-07-01' },
      ],
    });
    await engineSource.setEmployeeActive('2', false);
    expect(calls[2]!.path).toBe('/api/ob/employees/2/deactivate');
  });

  it('pages through every time entry and reports the total', async () => {
    const row = (id: number) => ({
      id,
      worker_type: 'employee',
      worker_id: 2,
      date: '2026-12-14',
      minutes: 60,
      billable: false,
      status: 'unbilled',
    });
    const calls = stubEngine((req) => {
      if (pathOf(req) !== 'GET /api/ob/time-activities') return undefined;
      const page = Number(new URL(req.url).searchParams.get('page'));
      const ids = page === 1 ? Array.from({ length: 500 }, (_, i) => i + 1) : [501, 502];
      return { body: { data: ids.map(row), pagination: { page, page_size: 500, total: 502 } } };
    });
    const list = await engineSource.timeActivities({ from: '2026-12-01' });
    expect(calls.map((c) => c.search)).toEqual([
      '?from=2026-12-01&page=1&page_size=500',
      '?from=2026-12-01&page=2&page_size=500',
    ]);
    expect(list.rows).toHaveLength(502);
    expect(list.total).toBe(502);
  });

  it('stops at the page cap and keeps the full total so the screen can say it is partial', async () => {
    const calls = stubEngine((req) => {
      if (pathOf(req) !== 'GET /api/ob/time-activities') return undefined;
      const page = Number(new URL(req.url).searchParams.get('page'));
      const data = Array.from({ length: 500 }, (_, i) => ({
        id: page * 1000 + i,
        worker_type: 'employee',
        worker_id: 2,
        date: '2026-12-14',
        minutes: 60,
        billable: false,
        status: 'unbilled',
      }));
      return { body: { data, pagination: { page, page_size: 500, total: 100_000 } } };
    });
    const list = await engineSource.timeActivities();
    expect(calls).toHaveLength(10);
    expect(list.rows).toHaveLength(5000);
    expect(list.total).toBe(100_000);
  });

  it('leaves bill rate undefined when the engine omits it (time-view-only role)', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/employees'
        ? {
            body: {
              data: [
                { id: 2, display_name: 'Avery Lane', active: true },
                { id: 3, display_name: 'Sam Reed', active: true, default_bill_rate: null, email: null },
                { id: 4, display_name: 'Kim Park', active: true, default_bill_rate: 27.385 },
              ],
            },
          }
        : undefined,
    );
    const list = await engineSource.employees();
    expect(list[0]!.defaultBillRate).toBeUndefined();
    expect(list[1]!.defaultBillRate).toBeNull();
    expect(list[2]!.defaultBillRate).toBe(27_385);
  });

  it('sends a blank bill rate as null so the engine applies its default', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/time-activities' ? { body: { id: 8 } } : undefined,
    );
    await engineSource.saveTimeActivity(null, {
      workerType: 'employee',
      workerId: '2',
      date: '2026-12-14',
      customerId: '9',
      projectId: null,
      itemId: '3',
      billable: true,
      billRate: null,
      description: '',
      minutes: 60,
    });
    expect(calls[0]!.body).toMatchObject({ billable: true, billRate: null, minutes: 60 });
  });

  it('lets the engine use the company accounting basis', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/projects/4/summary') return { body: { income: 0, hours: 0 } };
      if (p === 'GET /api/ob/projects/4/transactions') return { body: { rows: [], columns: [] } };
      if (p === 'GET /api/ob/project-reports/project-profitability')
        return { body: { rows: [], totals: { income: 0 } } };
      return undefined;
    });
    await engineSource.projectSummary('4');
    await engineSource.projectTransactions('4').catch(() => undefined);
    await engineSource.projectProfitability();
    for (const c of calls) expect(c.search).not.toContain('basis');
  });
});
