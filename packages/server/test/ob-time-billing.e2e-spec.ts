import {
  api,
  cancelLock,
  createCustomer,
  createEmployee,
  createProject,
  createServiceItem,
  createVendor,
  errorType,
  ledgerLines,
  rowTotal,
  today,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7.2: billable time on invoices through the B3 wrapper (AR3-AR7) and the
 * design note's worked example. See docs/evenbooks/design/m7-projects-time.md.
 */
let customerId: number;
let itemId: number;
let employeeId: number;

const timeEntry = async (projectId: number, minutes: number, billRate = 80) => {
  const res = await api().post('/ob/time-activities', {
    workerType: 'employee',
    workerId: employeeId,
    date: today,
    projectId,
    itemId,
    billable: true,
    billRate,
    minutes,
    description: 'Cabinets',
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const time = async (id: number) =>
  (await api().get(`/ob/time-activities/${id}`)).body;

describe('Evenbooks M7.2 billable time on invoices (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    customerId = await createCustomer();
    itemId = await createServiceItem();
    employeeId = await createEmployee(30, '2000-01-01');
  });

  it('reproduces the worked example and releases time on void', async () => {
    const projectId = await createProject(customerId);
    const t = await timeEntry(projectId, 450);
    let summary = (await api().get(`/ob/projects/${projectId}/summary`)).body;
    expect(summary.labor_cost).toBe(225);
    expect(summary.unbilled_time_amount).toBe(600);
    expect(summary.income).toBe(0);

    const vendorId = await createVendor();
    const bill = await api().post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: `M7-B-${uniq()}`,
      open: true,
      projectId,
      entries: [
        {
          index: 1,
          description: 'Subcontractor',
          costAccountId: 1019,
          quantity: 1,
          rate: 400,
        },
      ],
    });
    expect(bill.status).toBe(201);

    const inv = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: [],
      timeActivityIds: [t],
    });
    expect(inv.status).toBe(201);
    expect(inv.body.time_activity_ids).toEqual([t]);
    const invoiceId = inv.body.id;
    const invoice = await api().get(`/sale-invoices/${invoiceId}`);
    const body = invoice.body.data ?? invoice.body;
    expect(Number(body.total)).toBe(600);
    const line = body.entries[0];
    expect(Number(line.quantity)).toBe(7.5);
    expect(Number(line.rate)).toBe(80);
    expect(line.description).toContain('Cabinets');

    const billed = await time(t);
    expect(billed.status).toBe('billed');
    expect(billed.invoice_id).toBe(invoiceId);
    expect(billed.invoice_line_index).toBe(line.index);

    // Every invoice GL row carries the project (AR2).
    expect(await ledgerLines('SaleInvoice', invoiceId, '0')).toHaveLength(0);

    summary = (await api().get(`/ob/projects/${projectId}/summary`)).body;
    expect(summary).toMatchObject({
      income: 600,
      costs_in_books: 400,
      labor_cost: 225,
      total_costs: 625,
      profit: -25,
      unbilled_time_amount: 0,
    });

    // AR6: a billed entry is locked except for its description.
    const base = {
      workerType: 'employee',
      workerId: employeeId,
      date: today,
      projectId,
      itemId,
      billable: true,
      billRate: 80,
      minutes: 450,
    };
    const changeMinutes = await api().put(`/ob/time-activities/${t}`, {
      ...base,
      minutes: 460,
    });
    expect(errorType(changeMinutes)).toBe('TIME_ACTIVITY_BILLED');
    const changeDesc = await api().put(`/ob/time-activities/${t}`, {
      ...base,
      description: 'Cabinets and trim',
    });
    expect(changeDesc.status).toBe(200);
    expect(changeDesc.body.description).toBe('Cabinets and trim');
    const del = await api().delete(`/ob/time-activities/${t}`);
    expect(errorType(del)).toBe('TIME_ACTIVITY_BILLED');

    // Pulling it again is refused.
    const again = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      delivered: true,
      entries: [],
      timeActivityIds: [t],
    });
    expect(errorType(again)).toBe('TIME_ACTIVITY_NOT_UNBILLED');

    // Void (A1): income nets to zero, the time is Unbilled again.
    const voided = await api().post(`/sale-invoices/${invoiceId}/void`, {
      reason: 'e2e',
    });
    expect(voided.status).toBe(200);
    const released = await time(t);
    expect(released.status).toBe('unbilled');
    expect(released.invoice_id).toBeNull();
    summary = (await api().get(`/ob/projects/${projectId}/summary`)).body;
    expect(summary.income).toBe(0);
    expect(summary.unbilled_time_amount).toBe(600);
  });

  it('bills a time entry once when five invoices pull it in parallel (AR5)', async () => {
    const projectId = await createProject(customerId);
    const t = await timeEntry(projectId, 20, 100);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        api().post('/ob/sale-invoices', {
          customerId,
          invoiceDate: today,
          dueDate: today,
          delivered: true,
          projectId,
          entries: [],
          timeActivityIds: [t],
        }),
      ),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok).toHaveLength(1);
    results
      .filter((r) => r.status !== 201)
      .forEach((r) =>
        expect([
          'TIME_ACTIVITY_NOT_UNBILLED',
          'TIME_ACTIVITY_CHANGED',
        ]).toContain(errorType(r)),
      );
    const billed = await time(t);
    expect(billed.invoice_id).toBe(ok[0].body.id);
    // 20 min @ 100.00 = 0.33 h → 33.00 (AR4).
    const invoice = await api().get(`/sale-invoices/${ok[0].body.id}`);
    expect(Number((invoice.body.data ?? invoice.body).total)).toBe(33);
    const list = await api().get(
      `/ob/time-activities?project_id=${projectId}&status=billed`,
    );
    expect(list.body.data).toHaveLength(1);
  });

  it('releases time when a plain engine edit drops its line or a draft is deleted (AR3, AR6)', async () => {
    const projectId = await createProject(customerId);
    const t1 = await timeEntry(projectId, 60);
    const t2 = await timeEntry(projectId, 90);
    const inv = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: [{ index: 1, itemId, quantity: 1, rate: 5 }],
      timeActivityIds: [t1, t2],
    });
    expect(inv.status).toBe(201);
    const invoiceId = inv.body.id;
    const saved = (await api().get(`/sale-invoices/${invoiceId}`)).body;
    const entries = (saved.data ?? saved).entries;
    expect(entries).toHaveLength(3);
    // Plain engine edit keeps the manual line and t2's line, drops t1's.
    const keep = entries
      .filter((e: any) => Number(e.quantity) !== 1 || Number(e.rate) !== 80)
      .map((e: any) => ({
        index: e.index,
        itemId: e.item_id,
        quantity: Number(e.quantity),
        rate: Number(e.rate),
        description: e.description,
      }));
    expect(keep).toHaveLength(2);
    const edit = await api().put(`/sale-invoices/${invoiceId}`, {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: keep,
    });
    expect(edit.status).toBe(200);
    expect((await time(t1)).status).toBe('unbilled');
    expect((await time(t2)).status).toBe('billed');

    // Re-pull t1 through the wrapper edit.
    const reedit = await api().put(`/ob/sale-invoices/${invoiceId}`, {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: keep,
      timeActivityIds: [t1],
    });
    expect(reedit.status).toBe(200);
    expect((await time(t1)).invoice_id).toBe(invoiceId);

    // A draft invoice that is deleted releases its time.
    const t3 = await timeEntry(projectId, 30);
    const draft = await api().post('/ob/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: false,
      entries: [],
      timeActivityIds: [t3],
    });
    expect(draft.status).toBe(201);
    expect((await time(t3)).status).toBe('billed');
    const deleted = await api().delete(`/sale-invoices/${draft.body.id}`);
    expect(deleted.status).toBe(200);
    expect((await time(t3)).status).toBe('unbilled');
  });

  it('bills time under its own project (AR3a)', async () => {
    const projectA = await createProject(customerId);
    const projectB = await createProject(customerId);
    const tA = await timeEntry(projectA, 60, 50);
    const tB = await timeEntry(projectB, 60, 50);
    const invoice = (body: object) =>
      api().post('/ob/sale-invoices', {
        customerId,
        invoiceDate: today,
        dueDate: today,
        delivered: true,
        entries: [],
        ...body,
      });

    // Another project on the header is refused.
    const wrong = await invoice({ projectId: projectB, timeActivityIds: [tA] });
    expect(wrong.status).toBe(400);
    expect(errorType(wrong)).toBe('TIME_PROJECT_MISMATCH');
    // Entries from two projects are refused.
    const mixed = await invoice({ timeActivityIds: [tA, tB] });
    expect(mixed.status).toBe(400);
    expect(errorType(mixed)).toBe('TIME_PROJECTS_MIXED');
    expect((await time(tA)).status).toBe('unbilled');

    // No header project: the invoice takes the entries' project.
    const ok = await invoice({ timeActivityIds: [tA] });
    expect(ok.status).toBe(201);
    const saved = await api().get(`/sale-invoices/${ok.body.id}`);
    expect(Number((saved.body.data ?? saved.body).project_id)).toBe(projectA);
    expect(
      await ledgerLines('SaleInvoice', ok.body.id, String(projectA)),
    ).not.toHaveLength(0);
    expect(await ledgerLines('SaleInvoice', ok.body.id, '0')).toHaveLength(0);
    const summary = (await api().get(`/ob/projects/${projectA}/summary`)).body;
    expect(summary.income).toBe(50);

    // Moving the invoice to another project while it keeps the time is refused.
    const moved = await api().put(`/ob/sale-invoices/${ok.body.id}`, {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId: projectB,
      entries: (saved.body.data ?? saved.body).entries.map((e: any) => ({
        index: e.index,
        itemId: e.item_id,
        quantity: Number(e.quantity),
        rate: Number(e.rate),
        description: e.description,
      })),
    });
    expect(moved.status).toBe(400);
    expect(errorType(moved)).toBe('TIME_PROJECT_MISMATCH');
  });

  it('profitability partitions the P&L (AR7)', async () => {
    const rep = await api().get(
      `/ob/project-reports/project-profitability?from_date=${today}&to_date=${today}`,
    );
    expect(rep.status).toBe(200);
    const all = [...rep.body.rows, rep.body.no_project];
    const net = all.reduce(
      (a: number, r: any) =>
        a + Math.round((r.income - r.costs_in_books) * 100),
      0,
    );
    const pnl = await api().get(
      `/reports/profit-loss-sheet?fromDate=${today}&toDate=${today}`,
    );
    const pnlNet = rowTotal(pnl.body.data, 'NET_INCOME');
    expect(net).toBe(Math.round(pnlNet * 100));
    expect(
      Math.round(
        (rep.body.totals.income - rep.body.totals.costs_in_books) * 100,
      ),
    ).toBe(Math.round(pnlNet * 100));
    const unbilled = await api().get('/ob/project-reports/unbilled-time');
    expect(unbilled.status).toBe(200);
    const byWorker = await api().get(
      `/ob/project-reports/time-activities?group_by=worker&from_date=${today}&to_date=${today}`,
    );
    expect(byWorker.status).toBe(200);
    expect(byWorker.body.groups.length).toBeGreaterThan(0);
  });
});
