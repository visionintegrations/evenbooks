import {
  api,
  cancelLock,
  createCustomer,
  errorType,
  journalDocs,
  postAnchorExpense,
  today,
  trialBalance,
  uniq,
  yearJournal,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7-3d-c: billable trips become M7-3b charges (`source_type = 'trip'`), priced at
 * miles × the billable mileage rate, billed through the invoice and locked while billed.
 * See docs/evenbooks/design/m7-po-1099-mileage.md, "3d-c design (built)".
 *
 * The e2e tenant is shared: the billable and mileage settings this spec changes are read
 * first and put back afterwards, and every test uses its own customer and vehicle.
 * Trips are dated in TRIP_YEAR, which no other spec posts in, so the "trips post nothing" check
 * compares only that year's journal and can't pick up other specs' postings.
 */
const TRIP_YEAR = 2039;
let vehicleId: number;
let incomeAccountId: number;
let savedBillable: any;
let savedMileage: any;

const setRate = async (billableRatePerMile: number | null) => {
  const res = await api().put('/ob/mileage-settings', { billableRatePerMile });
  expect(res.status).toBe(200);
};

const tripBody = (customerId: number, over: Record<string, unknown> = {}) => ({
  tripDate: `${TRIP_YEAR}-02-03`,
  vehicleId,
  miles: 120,
  purposeType: 'business',
  purpose: 'Site visit',
  customerId,
  billable: true,
  ...over,
});

const createTrip = async (customerId: number, over = {}) => {
  const res = await api().post('/ob/trips', tripBody(customerId, over));
  expect(res.status).toBe(201);
  return res.body;
};

const getTrip = async (id: number) => (await api().get(`/ob/trips/${id}`)).body;

const tripCharges = async (customerId: number, status?: string) =>
  (
    (
      await api().get(
        `/ob/billable-charges?customerId=${customerId}${status ? `&status=${status}` : ''}`,
      )
    ).body.data as any[]
  ).filter((c) => c.source_type === 'trip');

const invoiceWith = (customerId: number, picks: object[]) =>
  api().post('/ob/sale-invoices', {
    customerId,
    invoiceDate: today,
    dueDate: today,
    delivered: true,
    entries: [],
    billableCharges: picks,
  });

const arBalance = async (customerId: number) => {
  const res = await api().get(
    `/reports/customer-balance-summary?asDate=${today}&customersIds[]=${customerId}`,
  );
  const row = (res.body?.data?.customers || []).find(
    (r: any) => r.id === customerId,
  );
  return row ? Number(row.total.amount) : 0;
};

const invoiceCount = async () =>
  Number(
    (await api().get('/sale-invoices?page=1&pageSize=1')).body?.pagination
      ?.total,
  );

describe('Evenbooks M7-3d-c billable trips (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    savedBillable = (await api().get('/ob/billable/settings')).body;
    savedMileage = (await api().get('/ob/mileage-settings')).body;
    // Default markup 10 %: trips must still bill at the rate, with no markup.
    const on = await api().put('/ob/billable/settings', {
      enabled: true,
      defaultMarkupPercent: 10,
    });
    expect(on.status).toBe(200);
    incomeAccountId = on.body.income_account_id;
    const v = await api().post('/ob/vehicles', {
      name: `M7-3d-c van ${uniq()}`,
    });
    vehicleId = v.body.id;
    await setRate(0.8);
  });

  afterAll(async () => {
    await api().put('/ob/billable/settings', {
      enabled: Boolean(savedBillable?.enabled),
      defaultMarkupPercent: savedBillable?.default_markup_percent ?? 0,
    });
    await api().put('/ob/mileage-settings', {
      billableRatePerMile: savedMileage?.billable_rate_per_mile ?? null,
      billableIncomeAccountId: savedMileage?.billable_income_account_id ?? null,
    });
  });

  it('worked example: 120 mi at 0.80 bills 96.00, locks the trip, and void releases it', async () => {
    const customerId = await createCustomer('M7-3d-c Worked');
    const anchorId = await postAnchorExpense(`${TRIP_YEAR}-01-10`);
    const before = await yearJournal(TRIP_YEAR);
    expect(journalDocs(before)).toEqual(
      expect.arrayContaining([`Expense:${anchorId}`]),
    );
    const trip = await createTrip(customerId);
    // Trips post nothing (acceptance test 1), billable or not.
    expect(await yearJournal(TRIP_YEAR)).toEqual(before);
    expect(trip).toMatchObject({
      billing_status: 'unbilled',
      billable_amount: 96,
      invoice_id: null,
    });
    const [charge] = await tripCharges(customerId, 'unbilled');
    expect(charge).toMatchObject({
      source_type: 'trip',
      source_id: trip.id,
      cost_amount: 96,
      amount: 96,
      description: `Mileage ${TRIP_YEAR}-02-03: 120 mi at 0.80/mi, Site visit`,
    });
    expect(String(charge.source_date)).toContain(`${TRIP_YEAR}-02`);
    expect(trip.billable_charge_id).toBe(charge.id);

    const inv = await invoiceWith(customerId, [{ id: charge.id }]);
    expect(inv.status).toBe(201);
    const invoice = (await api().get(`/sale-invoices/${inv.body.id}`)).body;
    const data = invoice.data ?? invoice;
    expect(Number(data.total)).toBe(96);
    expect(data.entries).toHaveLength(1);
    expect(data.entries[0].sell_account_id).toBe(incomeAccountId);
    expect(await arBalance(customerId)).toBe(96);
    const tb = await trialBalance();
    expect(tb.debit).toBeCloseTo(tb.credit, 2);

    const billed = await getTrip(trip.id);
    expect(billed).toMatchObject({
      billing_status: 'billed',
      invoice_id: inv.body.id,
      billable_amount: 96,
    });
    const billedCharge = (await api().get(`/ob/billable-charges/${charge.id}`))
      .body;
    expect(billedCharge).toMatchObject({
      status: 'billed',
      markup_amount: 0,
      invoice_id: inv.body.id,
    });

    // Locked: miles, customer, billable flag, delete. Notes stay editable.
    const other = await createCustomer('M7-3d-c Other');
    for (const change of [
      { miles: 121 },
      { customerId: other },
      { billable: false },
      { tripDate: `${TRIP_YEAR}-02-04` },
    ]) {
      const res = await api().put(
        `/ob/trips/${trip.id}`,
        tripBody(customerId, change),
      );
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('TRIP_BILLED');
    }
    const notes = await api().put(
      `/ob/trips/${trip.id}`,
      tripBody(customerId, { purpose: 'Site visit (north gate)' }),
    );
    expect(notes.status).toBe(200);
    const del = await api().delete(`/ob/trips/${trip.id}`);
    expect(del.status).toBe(400);
    expect(errorType(del)).toBe('TRIP_BILLED');

    // A rate change never re-prices a billed charge.
    await setRate(0.9);
    expect(
      (await api().get(`/ob/billable-charges/${charge.id}`)).body.cost_amount,
    ).toBe(96);

    const voided = await api().post(`/sale-invoices/${inv.body.id}/void`, {
      reason: 'M7-3d-c release',
    });
    expect(voided.status).toBe(200);
    expect(await arBalance(customerId)).toBe(0);
    const released = await getTrip(trip.id);
    expect(released.billing_status).toBe('unbilled');
    expect(released.invoice_id).toBeNull();
    // Unbilled again: it follows the current rate (0.90) and the trip can change.
    expect(released.billable_amount).toBe(108);
    const edit = await api().put(
      `/ob/trips/${trip.id}`,
      tripBody(customerId, { miles: 100 }),
    );
    expect(edit.status).toBe(200);
    expect(edit.body.billable_amount).toBe(90);
    await setRate(0.8);
    expect((await getTrip(trip.id)).billable_amount).toBe(80);
    expect((await api().delete(`/ob/trips/${trip.id}`)).status).toBe(200);
    expect((await api().get(`/ob/billable-charges/${charge.id}`)).status).toBe(
      404,
    );
  });

  it('keeps the unbilled charge in step with the trip and the rate', async () => {
    const customerId = await createCustomer('M7-3d-c Sync');
    const other = await createCustomer('M7-3d-c Sync Other');
    const trip = await createTrip(customerId, { miles: 10.01 });
    // 10.01 × 0.80 = 8.008 -> 8.01 (half up, per trip)
    expect((await tripCharges(customerId))[0].cost_amount).toBe(8.01);

    const moved = await api().put(
      `/ob/trips/${trip.id}`,
      tripBody(other, { miles: 10.01 }),
    );
    expect(moved.status).toBe(200);
    expect(await tripCharges(customerId)).toHaveLength(0);
    expect((await tripCharges(other))[0].source_id).toBe(trip.id);

    const off = await api().put(
      `/ob/trips/${trip.id}`,
      tripBody(other, { billable: false }),
    );
    expect(off.body.billing_status).toBe('not_billable');
    expect(await tripCharges(other)).toHaveLength(0);

    const on = await api().put(`/ob/trips/${trip.id}`, tripBody(other));
    expect(on.body.billing_status).toBe('unbilled');
    expect((await tripCharges(other))[0].cost_amount).toBe(96);

    await setRate(null);
    expect((await getTrip(trip.id)).billing_status).toBe('no_rate');
    expect(await tripCharges(other)).toHaveLength(0);
    await setRate(0.8);
    expect((await getTrip(trip.id)).billing_status).toBe('unbilled');
    expect((await tripCharges(other))[0].cost_amount).toBe(96);

    expect((await api().delete(`/ob/trips/${trip.id}`)).status).toBe(200);
    expect(await tripCharges(other)).toHaveLength(0);
  });

  it('refuses a markup on a trip charge and writes nothing', async () => {
    const customerId = await createCustomer('M7-3d-c Markup');
    const trip = await createTrip(customerId, { miles: 5 });
    const [charge] = await tripCharges(customerId);
    const count = await invoiceCount();
    const res = await invoiceWith(customerId, [
      { id: charge.id, markupPercent: 5 },
    ]);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('BILLABLE_MARKUP_INVALID');
    expect(await invoiceCount()).toBe(count);
    expect((await getTrip(trip.id)).billing_status).toBe('unbilled');
    // An explicit 0 % is fine.
    const ok = await invoiceWith(customerId, [
      { id: charge.id, markupPercent: 0 },
    ]);
    expect(ok.status).toBe(201);
    await api().post(`/sale-invoices/${ok.body.id}/void`, { reason: 'x' });
    expect((await api().delete(`/ob/trips/${trip.id}`)).status).toBe(200);
  });

  it('credits the mileage income account when one is set', async () => {
    const accounts = (await api().get('/accounts')).body;
    const list = (accounts.accounts ?? accounts.data ?? accounts) as any[];
    const own = list.find(
      (a) => a.account_type === 'income' && a.id !== incomeAccountId,
    );
    // Only an income or other-income account can take billed mileage.
    const expense = list.find((a) => a.account_type === 'expense');
    const refused = await api().put('/ob/mileage-settings', {
      billableIncomeAccountId: expense.id,
    });
    expect(refused.status).toBe(400);
    expect(errorType(refused)).toBe('MILEAGE_ACCOUNT_INVALID');
    const set = await api().put('/ob/mileage-settings', {
      billableIncomeAccountId: own.id,
    });
    expect(set.status).toBe(200);
    try {
      const customerId = await createCustomer('M7-3d-c Account');
      const trip = await createTrip(customerId, { miles: 2.5 });
      const [charge] = await tripCharges(customerId);
      const inv = await invoiceWith(customerId, [{ id: charge.id }]);
      expect(inv.status).toBe(201);
      const invoice = (await api().get(`/sale-invoices/${inv.body.id}`)).body;
      const data = invoice.data ?? invoice;
      expect(data.entries[0].sell_account_id).toBe(own.id);
      expect(Number(data.total)).toBe(2);
      await api().post(`/sale-invoices/${inv.body.id}/void`, { reason: 'x' });
      expect((await api().delete(`/ob/trips/${trip.id}`)).status).toBe(200);
    } finally {
      await api().put('/ob/mileage-settings', {
        billableIncomeAccountId: null,
      });
    }
  });
});
