import {
  api,
  cancelLock,
  createCustomer,
  createEmployee,
  createProject,
  createServiceItem,
  createVendor,
  errorType,
  today,
  trialBalance,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7.2: time activities and weekly timesheets are non-posting (AR1); rates
 * snapshot at save. See docs/evenbooks/design/m7-projects-time.md.
 */
let customerId: number;
let projectId: number;
let itemId: number;
let employeeId: number;

describe('Evenbooks M7.2 time activities (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    customerId = await createCustomer();
    projectId = await createProject(customerId);
    itemId = await createServiceItem(90);
    employeeId = await createEmployee(30, '2000-01-01');
  });

  it('records time without posting anything (AR1) and snapshots the cost rate', async () => {
    const before = await trialBalance();
    const res = await api().post('/ob/time-activities', {
      workerType: 'employee',
      workerId: employeeId,
      date: today,
      projectId,
      itemId,
      billable: true,
      billRate: 80,
      startTime: '08:00',
      endTime: '16:30',
      breakMinutes: 60,
      description: 'Cabinets',
    });
    expect(res.status).toBe(201);
    expect(res.body.minutes).toBe(450);
    expect(res.body.customer_id).toBe(customerId);
    expect(res.body.billable_hours).toBe(7.5);
    expect(res.body.billable_amount).toBe(600);
    expect(res.body.cost_rate).toBe(30);
    expect(res.body.labor_cost).toBe(225);
    expect(res.body.status).toBe('unbilled');
    expect(await trialBalance()).toEqual(before);

    // A later rate change never rewrites saved time.
    await api().put(`/ob/cost-rates/employee/${employeeId}`, {
      rates: [
        { costRate: 30, effectiveFrom: '2000-01-01' },
        { costRate: 99, effectiveFrom: '2000-01-02' },
      ],
    });
    const again = await api().get(`/ob/time-activities/${res.body.id}`);
    expect(again.body.cost_rate).toBe(30);
    const later = await api().post('/ob/time-activities', {
      workerType: 'employee',
      workerId: employeeId,
      date: today,
      projectId,
      minutes: 20,
    });
    expect(later.body.cost_rate).toBe(99);
    expect(later.body.status).toBe('not_billable');

    const edited = await api().put(`/ob/time-activities/${later.body.id}`, {
      workerType: 'employee',
      workerId: employeeId,
      date: today,
      projectId,
      minutes: 30,
    });
    expect(edited.body.minutes).toBe(30);
    const del = await api().delete(`/ob/time-activities/${later.body.id}`);
    expect(del.status).toBe(200);
    expect(await trialBalance()).toEqual(before);
  });

  it('refuses deleting a customer, vendor or item that projects or time use', async () => {
    const owner = await createCustomer();
    await createProject(owner);
    const delCustomer = await api().delete(`/customers/${owner}`);
    expect(delCustomer.status).toBe(400);
    expect(errorType(delCustomer)).toBe('CONTACT_IN_USE_BY_PROJECTS');

    const vendorId = await createVendor();
    const service = await createServiceItem(50);
    const t = await api().post('/ob/time-activities', {
      workerType: 'vendor',
      workerId: vendorId,
      date: today,
      projectId,
      itemId: service,
      billable: true,
      billRate: 50,
      minutes: 30,
    });
    expect(t.status).toBe(201);
    const delVendor = await api().delete(`/vendors/${vendorId}`);
    expect(delVendor.status).toBe(400);
    expect(errorType(delVendor)).toBe('CONTACT_IN_USE_BY_PROJECTS');
    const delItem = await api().delete(`/items/${service}`);
    expect(delItem.status).toBe(400);
    expect(errorType(delItem)).toBe('ITEM_IN_USE_BY_TIME');

    // Unused records still delete.
    const spare = await createCustomer();
    expect((await api().delete(`/customers/${spare}`)).status).toBe(200);
  });

  it('validates duration, service item, rate and customer', async () => {
    const base = { workerType: 'employee', workerId: employeeId, date: today };
    const bad = await api().post('/ob/time-activities', {
      ...base,
      startTime: '10:00',
      endTime: '09:00',
    });
    expect(errorType(bad)).toBe('TIME_INVALID_DURATION');
    const none = await api().post('/ob/time-activities', base);
    expect(errorType(none)).toBe('TIME_INVALID_DURATION');
    const noCustomer = await api().post('/ob/time-activities', {
      ...base,
      minutes: 60,
      billable: true,
      itemId,
      billRate: 10,
    });
    expect(errorType(noCustomer)).toBe('TIME_CUSTOMER_REQUIRED');
    const otherCustomer = await createCustomer('M7 Other');
    const mismatch = await api().post('/ob/time-activities', {
      ...base,
      minutes: 60,
      customerId: otherCustomer,
      projectId,
    });
    expect(errorType(mismatch)).toBe('TIME_CUSTOMER_MISMATCH');
    const noRateItem = await createServiceItem(null);
    const noRate = await api().post('/ob/time-activities', {
      ...base,
      minutes: 60,
      customerId,
      itemId: noRateItem,
      billable: true,
    });
    expect(errorType(noRate)).toBe('TIME_RATE_REQUIRED');
    // The item's sell price is the default rate.
    const dflt = await api().post('/ob/time-activities', {
      ...base,
      minutes: 60,
      customerId,
      itemId,
      billable: true,
    });
    expect(dflt.body.bill_rate).toBe(90);
    // Vendor time is allowed (billable) but never carries a labor cost (decision Q3).
    const vendorId = await createVendor();
    const vendorTime = await api().post('/ob/time-activities', {
      workerType: 'vendor',
      workerId: vendorId,
      date: today,
      minutes: 60,
      customerId,
    });
    expect(vendorTime.status).toBe(201);
    expect(vendorTime.body.cost_rate).toBeNull();
    expect(vendorTime.body.labor_cost).toBe(0);
  });

  it('saves a weekly timesheet as one entry per cell and deletes cleared cells', async () => {
    const employee2 = await createEmployee(20, '2000-01-01');
    const sheet = await api().get(
      `/ob/timesheets?worker_type=employee&worker_id=${employee2}&week_of=2026-03-04`,
    );
    expect(sheet.status).toBe(200);
    const days: string[] = sheet.body.week_dates;
    expect(days).toHaveLength(7);
    const put = await api().put('/ob/timesheets', {
      workerType: 'employee',
      workerId: employee2,
      weekOf: '2026-03-04',
      rows: [
        {
          projectId,
          itemId,
          billable: true,
          billRate: 50,
          description: 'Framing',
          cells: [
            { date: days[1], minutes: 480 },
            { date: days[2], minutes: 240 },
            { date: days[3], minutes: 0 },
          ],
        },
        {
          customerId,
          description: 'Site visit',
          cells: [{ date: days[1], minutes: 30 }],
        },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.total_minutes).toBe(750);
    expect(put.body.rows).toHaveLength(2);
    const framing = put.body.rows.find((r: any) => r.description === 'Framing');
    expect(framing.cells).toHaveLength(2);
    expect(framing.timesheet_group_id).toBeTruthy();

    // Second save: change one cell, clear another, drop the second row entirely.
    const [c1, c2] = framing.cells;
    const put2 = await api().put('/ob/timesheets', {
      workerType: 'employee',
      workerId: employee2,
      weekOf: days[0],
      rows: [
        {
          projectId,
          itemId,
          billable: true,
          billRate: 50,
          description: 'Framing',
          cells: [
            { id: c1.id, date: c1.date, minutes: 420 },
            { id: c2.id, date: c2.date, minutes: 0 },
          ],
        },
      ],
    });
    expect(put2.status).toBe(200);
    expect(put2.body.total_minutes).toBe(420);
    expect(put2.body.rows).toHaveLength(1);
    expect(put2.body.rows[0].cells[0].id).toBe(c1.id);

    const outside = await api().put('/ob/timesheets', {
      workerType: 'employee',
      workerId: employee2,
      weekOf: days[0],
      rows: [{ customerId, cells: [{ date: '2026-04-01', minutes: 5 }] }],
    });
    expect(errorType(outside)).toBe('TIME_TIMESHEET_DATE_OUTSIDE_WEEK');
  });
});
