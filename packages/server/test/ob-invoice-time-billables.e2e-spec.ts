import { faker } from '@faker-js/faker';
import {
  api,
  cancelLock,
  createCustomer,
  createEmployee,
  createProject,
  createServiceItem,
  errorType,
  today,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7.2 + M7-3b + B3: one invoice that pulls billable time, billable charges and
 * delayed charges together through the B3 wrapper. Line order is user lines, time,
 * charges, delayed lines; time and charges share one project (AR3a).
 */
let customerId: number;
let itemId: number;
let employeeId: number;
let projectA: number;
let projectB: number;

const timeEntry = async (projectId: number, minutes: number) => {
  const res = await api().post('/ob/time-activities', {
    workerType: 'employee',
    workerId: employeeId,
    date: today,
    projectId,
    itemId,
    billable: true,
    billRate: 80,
    minutes,
    description: 'Framing',
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

/** A published expense with one billable line; returns its unbilled charge id. */
const billableCharge = async (projectId: number, amount: number) => {
  const exp = await api().post('/expenses', {
    exchangeRate: 1,
    paymentAccountId: 1000,
    referenceNo: faker.string.alphanumeric(10),
    publish: true,
    paymentDate: today,
    categories: [
      {
        index: 1,
        expenseAccountId: 1021,
        amount,
        description: 'Lumber',
        billable: true,
        billableCustomerId: customerId,
        projectId,
      },
    ],
  });
  expect(exp.status).toBe(201);
  const list = (
    await api().get(
      `/ob/billable-charges?customerId=${customerId}&status=unbilled`,
    )
  ).body.data as any[];
  const charge = list.find((c) => c.source_id === exp.body.id);
  expect(charge).toBeTruthy();
  expect(Number(charge.project_id)).toBe(projectId);
  return charge.id as number;
};

const delayedCharge = async (rate: number) => {
  const res = await api().post('/ob/delayed-transactions', {
    type: 'charge',
    customerId,
    transactionDate: today,
    lines: [{ itemId, quantity: 1, rate }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const time = async (id: number) =>
  (await api().get(`/ob/time-activities/${id}`)).body;
const charge = async (id: number) =>
  (await api().get(`/ob/billable-charges/${id}`)).body;
const delayed = async (id: number) =>
  (await api().get(`/ob/delayed-transactions/${id}`)).body;
const invoice = async (id: number) => {
  const res = await api().get(`/sale-invoices/${id}`);
  return res.body.data ?? res.body;
};

const userLine = { index: 1, itemId: 0, quantity: 1, rate: 200 };
const base = () => ({
  customerId,
  invoiceDate: today,
  dueDate: today,
  delivered: true,
});

describe('Evenbooks invoice with time, billable charges and delayed charges (e2e)', () => {
  let t1: number;
  let t2: number;
  let c1: number;
  let c2: number;
  let d1: number;

  let wasEnabled = false;

  beforeAll(async () => {
    await cancelLock();
    wasEnabled = !!(await api().get('/ob/billable/settings')).body?.enabled;
    const s = await api().put('/ob/billable/settings', {
      enabled: true,
      defaultMarkupPercent: 10,
    });
    expect(s.status).toBe(200);
    customerId = await createCustomer('M7 Mixed Customer');
    itemId = await createServiceItem();
    // B3 matches delayed lines by item, so the user line uses another item.
    userLine.itemId = await createServiceItem(200);
    employeeId = await createEmployee(30, '2000-01-01');
    projectA = await createProject(customerId);
    projectB = await createProject(customerId);
    t1 = await timeEntry(projectA, 120); // 2 h x 80 = 160
    t2 = await timeEntry(projectB, 60);
    c1 = await billableCharge(projectA, 100); // + 10 % = 110
    c2 = await billableCharge(projectB, 40);
    d1 = await delayedCharge(50);
  });

  // Leave the company's billable setting as this spec found it (other specs expect it off).
  afterAll(async () => {
    await api().put('/ob/billable/settings', { enabled: wasEnabled });
  });

  it('refuses time and charges from different projects, and links nothing', async () => {
    const mixed = await api().post('/ob/sale-invoices', {
      ...base(),
      entries: [],
      timeActivityIds: [t1],
      billableCharges: [{ id: c2 }],
    });
    expect(mixed.status).toBe(400);
    expect(errorType(mixed)).toBe('TIME_PROJECTS_MIXED');

    const header = await api().post('/ob/sale-invoices', {
      ...base(),
      projectId: projectA,
      entries: [],
      billableCharges: [{ id: c2 }],
    });
    expect(header.status).toBe(400);
    expect(errorType(header)).toBe('TIME_PROJECT_MISMATCH');

    const chargesOnly = await api().post('/ob/sale-invoices', {
      ...base(),
      entries: [],
      billableCharges: [{ id: c1 }, { id: c2 }],
    });
    expect(chargesOnly.status).toBe(400);
    expect(errorType(chargesOnly)).toBe('TIME_PROJECTS_MIXED');

    expect((await time(t1)).status).toBe('unbilled');
    expect((await charge(c1)).status).toBe('unbilled');
    expect((await charge(c2)).status).toBe('unbilled');
  });

  it('orders lines user, time, charges, delayed; edit and void release everything', async () => {
    const created = await api().post('/ob/sale-invoices', {
      ...base(),
      entries: [userLine],
      timeActivityIds: [t1],
      billableCharges: [{ id: c1 }],
      delayedTransactionIds: [d1],
    });
    expect(created.status).toBe(201);
    expect(created.body.time_activity_ids).toEqual([t1]);
    expect(created.body.billable_charge_ids).toEqual([c1]);
    expect(created.body.delayed_transaction_ids).toEqual([d1]);
    const invoiceId = created.body.id as number;

    const saved = await invoice(invoiceId);
    // The shared project comes from the time and the charge.
    expect(Number(saved.project_id)).toBe(projectA);
    expect(Number(saved.total)).toBe(200 + 160 + 110 + 50);
    const lines = [...saved.entries].sort(
      (a: any, b: any) => a.index - b.index,
    );
    expect(Number(lines[0].rate)).toBe(200);
    expect(Number(lines[1].quantity)).toBe(2);
    expect(Number(lines[1].rate)).toBe(80);
    const chargeLines = lines.slice(2, -1);
    expect(chargeLines.length).toBeGreaterThanOrEqual(1);
    expect(
      chargeLines.reduce(
        (s: number, l: any) => s + Number(l.quantity) * Number(l.rate),
        0,
      ),
    ).toBe(110);
    expect(Number(lines[lines.length - 1].rate)).toBe(50);

    // Links point at the right lines.
    const billedTime = await time(t1);
    expect(billedTime).toMatchObject({
      status: 'billed',
      invoice_id: invoiceId,
      invoice_line_index: lines[1].index,
    });
    const billedCharge = await charge(c1);
    expect(billedCharge).toMatchObject({
      status: 'billed',
      invoice_id: invoiceId,
      invoice_line_index: chargeLines[0].index,
    });
    expect(await delayed(d1)).toMatchObject({
      status: 'closed',
      invoice_id: invoiceId,
    });

    // Adding a charge from another project on edit is refused; nothing moves.
    const keepAll = lines.map((l: any) => ({
      index: l.index,
      itemId: l.item_id,
      quantity: Number(l.quantity),
      rate: Number(l.rate),
      description: l.description,
      sellAccountId: l.sell_account_id,
    }));
    const wrong = await api().put(`/ob/sale-invoices/${invoiceId}`, {
      ...base(),
      projectId: projectA,
      entries: keepAll,
      billableCharges: [{ id: c2 }],
    });
    expect(wrong.status).toBe(400);
    expect(errorType(wrong)).toBe('TIME_PROJECT_MISMATCH');
    expect((await charge(c2)).status).toBe('unbilled');
    expect((await charge(c1)).status).toBe('billed');
    expect((await time(t1)).status).toBe('billed');

    // Edit down to the user line: time, charge and delayed charge all come back.
    const trimmed = await api().put(`/ob/sale-invoices/${invoiceId}`, {
      ...base(),
      projectId: projectA,
      entries: [userLine],
    });
    expect(trimmed.status).toBe(200);
    expect(Number((await invoice(invoiceId)).total)).toBe(200);
    expect((await time(t1)).status).toBe('unbilled');
    expect((await charge(c1)).status).toBe('unbilled');
    expect((await delayed(d1)).status).toBe('open');

    // Pull all three again on edit, then void: everything is released.
    const again = await api().put(`/ob/sale-invoices/${invoiceId}`, {
      ...base(),
      projectId: projectA,
      entries: [userLine],
      timeActivityIds: [t1],
      billableCharges: [{ id: c1 }],
      delayedTransactionIds: [d1],
    });
    expect(again.status).toBe(200);
    expect(Number((await invoice(invoiceId)).total)).toBe(520);
    expect((await time(t1)).invoice_id).toBe(invoiceId);
    expect((await charge(c1)).invoice_id).toBe(invoiceId);
    expect((await delayed(d1)).invoice_id).toBe(invoiceId);

    const voided = await api().post(`/sale-invoices/${invoiceId}/void`, {
      reason: 'mixed release',
    });
    expect(voided.status).toBe(200);
    expect((await time(t1)).status).toBe('unbilled');
    expect((await charge(c1)).status).toBe('unbilled');
    expect((await delayed(d1)).status).toBe('open');

    // Project B on its own still bills.
    const b = await api().post('/ob/sale-invoices', {
      ...base(),
      entries: [],
      timeActivityIds: [t2],
      billableCharges: [{ id: c2, markupPercent: 0 }],
    });
    expect(b.status).toBe(201);
    expect(Number((await invoice(b.body.id)).project_id)).toBe(projectB);
    expect(Number((await invoice(b.body.id)).total)).toBe(80 + 40);
    await api().post(`/sale-invoices/${b.body.id}/void`, { reason: 'cleanup' });
  });
});
