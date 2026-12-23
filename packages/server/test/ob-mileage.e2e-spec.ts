import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import {
  api,
  cancelLock,
  createCustomer,
  errorType,
  journalDocs,
  postAnchorExpense,
  uniq,
  yearJournal,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7-3d-a: vehicles, trips, mileage rates and the mileage deduction report.
 * See docs/evenbooks/design/m7-po-1099-mileage.md, section "M7-3d Mileage".
 *
 * Mileage rates are company-wide and the e2e tenant is shared, so every test uses its
 * own far-past year (and its own vehicle) to stay independent of other tests' rates.
 * The ledger check uses POST_YEAR instead: no other spec posts in it, so comparing only that
 * year's journal can't pick up postings from other specs or their leftover background jobs.
 */
const POST_YEAR = 2038;
let customerId: number;

const createVehicle = async (name = 'M7 Car', active?: boolean) => {
  const res = await api().post('/ob/vehicles', {
    name: `${name} ${uniq()}`,
    ...(active === undefined ? {} : { active }),
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

/** Creates the rate, or resets it when a retry or an earlier run already created that date. */
const createRate = async (effectiveFrom: string, ratePerMile: number) => {
  const res = await api().post('/ob/mileage-rates', {
    effectiveFrom,
    ratePerMile,
  });
  if (errorType(res) === 'MILEAGE_RATE_DUPLICATE_DATE') {
    const list = await api().get('/ob/mileage-rates');
    const row = list.body.data.find(
      (r: any) => r.effective_from === effectiveFrom,
    );
    const put = await api().put(`/ob/mileage-rates/${row.id}`, {
      effectiveFrom,
      ratePerMile,
    });
    expect(put.status).toBe(200);
    return row.id as number;
  }
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const createTrip = async (body: Record<string, unknown>) => {
  const res = await api().post('/ob/trips', {
    purposeType: 'business',
    purpose: 'Site visit',
    ...body,
  });
  expect(res.status).toBe(201);
  return res.body;
};

const deduction = (from: string, to: string, vehicleId: number) =>
  api().get(
    `/ob/reports/mileage-deduction?from_date=${from}&to_date=${to}&vehicle_id=${vehicleId}`,
  );

describe('Evenbooks M7-3d mileage (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    customerId = await createCustomer('M7 Mileage Customer');
  });

  it('posts nothing: vehicles, trips and rates leave the ledger unchanged', async () => {
    const anchorId = await postAnchorExpense(`${POST_YEAR}-01-10`);
    const before = await yearJournal(POST_YEAR);
    expect(journalDocs(before)).toEqual(
      expect.arrayContaining([`Expense:${anchorId}`]),
    );
    const vehicleId = await createVehicle();
    await createRate(`${POST_YEAR}-01-01`, 0.2);
    const trip = await createTrip({
      tripDate: `${POST_YEAR}-03-01`,
      vehicleId,
      miles: 55.5,
      customerId,
      billable: true,
    });
    const edit = await api().put(`/ob/trips/${trip.id}`, {
      tripDate: `${POST_YEAR}-03-02`,
      vehicleId,
      miles: 60,
      purposeType: 'business',
      purpose: 'Site visit, edited',
    });
    expect(edit.status).toBe(200);
    expect(edit.body.miles).toBe(60);
    expect(edit.body.billable).toBe(false);
    const del = await api().delete(`/ob/trips/${trip.id}`);
    expect(del.status).toBe(200);
    expect(await yearJournal(POST_YEAR)).toEqual(before);
    const gone = await api().get(`/ob/trips/${trip.id}`);
    expect(gone.status).toBe(404);
    expect(errorType(gone)).toBe('TRIP_NOT_FOUND');
  });

  it('computes the worked example: 120 business miles × 0.700 = 84.00, personal miles not deducted', async () => {
    const vehicleId = await createVehicle('M7 Worked');
    await createRate('1982-01-01', 0.7);
    const business = await createTrip({
      tripDate: '1982-05-10',
      vehicleId,
      miles: 120,
      customerId,
      billable: true,
      startPlace: 'Office',
      endPlace: 'Client site',
    });
    expect(business.billable).toBe(true);
    expect(business.customer_id).toBe(customerId);
    expect(business.deduction).toBe(84);
    await createTrip({
      tripDate: '1982-05-11',
      vehicleId,
      miles: 40,
      purposeType: 'personal',
      purpose: 'Groceries',
    });

    const res = await deduction('1982-01-01', '1982-12-31', vehicleId);
    expect(res.status).toBe(200);
    expect(res.body.vehicles).toHaveLength(1);
    const v = res.body.vehicles[0];
    expect(v.vehicle_id).toBe(vehicleId);
    expect(v.business_miles).toBe(120);
    expect(v.personal_miles).toBe(40);
    expect(v.deduction).toBe(84);
    expect(v.rows).toHaveLength(2);
    expect(res.body.total.deduction).toBe(84);
    const row = v.rows.find((r: any) => r.trip_id === business.id);
    expect(row.rate_per_mile).toBe(0.7);
    expect(row.deduction).toBe(84);
  });

  it('uses the rate in force on each trip date, splitting at a 1 July change', async () => {
    const vehicleId = await createVehicle('M7 Split');
    await createRate('1983-01-01', 0.7);
    await createRate('1983-07-01', 0.75);
    await createTrip({ tripDate: '1983-06-30', vehicleId, miles: 100 });
    await createTrip({ tripDate: '1983-07-01', vehicleId, miles: 100 });
    await createTrip({ tripDate: '1983-12-31', vehicleId, miles: 10.01 });

    const res = await deduction('1983-01-01', '1983-12-31', vehicleId);
    expect(res.status).toBe(200);
    const v = res.body.vehicles[0];
    const rates = v.rows.map((r: any) => [r.trip_date, r.rate_per_mile]);
    expect(rates).toEqual(
      expect.arrayContaining([
        ['1983-06-30', 0.7],
        ['1983-07-01', 0.75],
        ['1983-12-31', 0.75],
      ]),
    );
    // 70.00 + 75.00 + round_half_up(10.01 × 0.75 = 7.5075) 7.51
    expect(v.deduction).toBe(152.51);
    expect(v.business_miles).toBe(210.01);
  });

  it('answers MILEAGE_RATE_MISSING with the dates that lack a rate, never a silent zero', async () => {
    const vehicleId = await createVehicle('M7 Missing');
    // 1970 is before every rate any test creates.
    await createTrip({ tripDate: '1970-03-05', vehicleId, miles: 12 });
    await createTrip({ tripDate: '1970-02-01', vehicleId, miles: 3 });
    // Personal trips never need a rate.
    await createTrip({
      tripDate: '1970-01-15',
      vehicleId,
      miles: 9,
      purposeType: 'personal',
    });
    const res = await deduction('1970-01-01', '1970-12-31', vehicleId);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('MILEAGE_RATE_MISSING');
    expect(res.body.errors[0].payload.dates).toEqual([
      '1970-02-01',
      '1970-03-05',
    ]);
  });

  it('refuses billable personal trips, billable trips without a customer and bad miles', async () => {
    const vehicleId = await createVehicle('M7 Rules');
    const base = {
      tripDate: '1984-02-02',
      vehicleId,
      purpose: 'Rules',
    };
    const personal = await api().post('/ob/trips', {
      ...base,
      miles: 5,
      purposeType: 'personal',
      billable: true,
      customerId,
    });
    expect(personal.status).toBe(400);
    expect(errorType(personal)).toBe('TRIP_PERSONAL_NOT_BILLABLE');

    const noCustomer = await api().post('/ob/trips', {
      ...base,
      miles: 5,
      purposeType: 'business',
      billable: true,
    });
    expect(errorType(noCustomer)).toBe('TRIP_BILLABLE_NEEDS_CUSTOMER');

    for (const miles of [0, -4, 1.234, 'abc']) {
      const bad = await api().post('/ob/trips', {
        ...base,
        miles,
        purposeType: 'business',
      });
      expect(bad.status).toBe(400);
      expect(errorType(bad)).toBe('TRIP_MILES_INVALID');
    }

    const badType = await api().post('/ob/trips', {
      ...base,
      miles: 5,
      purposeType: 'commute',
    });
    expect(badType.status).toBe(400);
  });

  it('refuses a duplicate rate start date and edits and deletes rates', async () => {
    const id = await createRate('1985-01-01', 0.58);
    const dup = await api().post('/ob/mileage-rates', {
      effectiveFrom: '1985-01-01',
      ratePerMile: 0.6,
    });
    expect(dup.status).toBe(400);
    expect(errorType(dup)).toBe('MILEAGE_RATE_DUPLICATE_DATE');
    const zero = await api().post('/ob/mileage-rates', {
      effectiveFrom: '1985-02-01',
      ratePerMile: 0,
    });
    expect(errorType(zero)).toBe('MILEAGE_RATE_INVALID');

    const edit = await api().put(`/ob/mileage-rates/${id}`, {
      effectiveFrom: '1985-01-01',
      ratePerMile: 0.585,
    });
    expect(edit.status).toBe(200);
    expect(edit.body.rate_per_mile).toBe(0.585);
    const list = await api().get('/ob/mileage-rates');
    expect(list.body.data.map((r: any) => r.id)).toContain(id);
    const del = await api().delete(`/ob/mileage-rates/${id}`);
    expect(del.status).toBe(200);
    const gone = await api().get(`/ob/mileage-rates/${id}`);
    expect(gone.status).toBe(404);
  });

  it('blocks deleting a vehicle with trips and new trips on an inactive vehicle', async () => {
    const vehicleId = await createVehicle('M7 InUse');
    const trip = await createTrip({
      tripDate: '1986-04-04',
      vehicleId,
      miles: 8,
    });
    const del = await api().delete(`/ob/vehicles/${vehicleId}`);
    expect(del.status).toBe(400);
    expect(errorType(del)).toBe('VEHICLE_IN_USE');

    const off = await api().put(`/ob/vehicles/${vehicleId}`, {
      name: `M7 InUse off ${uniq()}`,
      active: false,
    });
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    const blocked = await api().post('/ob/trips', {
      tripDate: '1986-04-05',
      vehicleId,
      miles: 3,
      purposeType: 'business',
    });
    expect(errorType(blocked)).toBe('VEHICLE_INACTIVE');
    // An existing trip on the now inactive vehicle can still be corrected.
    const fix = await api().put(`/ob/trips/${trip.id}`, {
      tripDate: '1986-04-04',
      vehicleId,
      miles: 9,
      purposeType: 'business',
    });
    expect(fix.status).toBe(200);

    const empty = await createVehicle('M7 Empty');
    const ok = await api().delete(`/ob/vehicles/${empty}`);
    expect(ok.status).toBe(200);
    const missing = await api().get(`/ob/vehicles/${empty}`);
    expect(missing.status).toBe(404);
  });

  it('filters trips by date, vehicle, purpose type and customer', async () => {
    const a = await createVehicle('M7 Filter A');
    const b = await createVehicle('M7 Filter B');
    const t1 = await createTrip({
      tripDate: '1987-01-10',
      vehicleId: a,
      miles: 1,
      customerId,
    });
    const t2 = await createTrip({
      tripDate: '1987-02-10',
      vehicleId: a,
      miles: 2,
      purposeType: 'personal',
    });
    const t3 = await createTrip({
      tripDate: '1987-03-10',
      vehicleId: b,
      miles: 3,
    });
    const ids = async (qs: string) => {
      const res = await api().get(`/ob/trips?${qs}`);
      expect(res.status).toBe(200);
      return res.body.data.map((t: any) => t.id);
    };
    expect(await ids(`vehicle_id=${a}`)).toEqual([t2.id, t1.id]);
    expect(await ids(`vehicle_id=${a}&purpose_type=personal`)).toEqual([t2.id]);
    expect(
      await ids(`from_date=1987-02-01&to_date=1987-03-31&vehicle_id=${b}`),
    ).toEqual([t3.id]);
    const byCustomer = await ids(
      `customer_id=${customerId}&from_date=1987-01-01&to_date=1987-12-31`,
    );
    expect(byCustomer).toContain(t1.id);
    expect(byCustomer).not.toContain(t3.id);
  });

  it('pages the trips list (default 100, page_size at most 500)', async () => {
    const vehicleId = await createVehicle('M7 Paging');
    const made: number[] = [];
    for (const d of ['1989-01-01', '1989-01-02', '1989-01-03']) {
      made.push((await createTrip({ tripDate: d, vehicleId, miles: 1 })).id);
    }
    const page = (n: number) =>
      api().get(`/ob/trips?vehicle_id=${vehicleId}&page=${n}&page_size=2`);
    const first = await page(1);
    expect(first.status).toBe(200);
    expect(first.body.data.map((t: any) => t.id)).toEqual([made[2], made[1]]);
    expect(first.body.pagination).toEqual({ page: 1, page_size: 2, total: 3 });
    const second = await page(2);
    expect(second.body.data.map((t: any) => t.id)).toEqual([made[0]]);
    const all = await api().get(`/ob/trips?vehicle_id=${vehicleId}`);
    expect(all.body.pagination).toEqual({ page: 1, page_size: 100, total: 3 });
    const tooBig = await api().get(`/ob/trips?page_size=501`);
    expect(tooBig.status).toBe(400);
  });

  it('sorts and filters every matching trip before paging, by allowed columns only', async () => {
    const vehicleId = await createVehicle('M7 Columns');
    const made: number[] = [];
    for (const [tripDate, miles, purpose] of [
      ['1991-01-01', 30, 'Alpha visit'],
      ['1991-01-02', 5, 'Beta run'],
      ['1991-01-03', 100, 'Gamma visit'],
    ] as const) {
      const t = await createTrip({ tripDate, vehicleId, miles, purpose });
      made.push(t.id);
    }
    const list = (params: Record<string, string>) =>
      api().get(
        `/ob/trips?${new URLSearchParams({ vehicle_id: String(vehicleId), page_size: '2', ...params })}`,
      );
    const ids = (res: any) => res.body.data.map((t: any) => t.id);

    // The smallest trip is not on the first page by date: the whole list is sorted.
    const sorted = await list({ sort: 'miles', direction: 'asc' });
    expect(sorted.status).toBe(200);
    expect(ids(sorted)).toEqual([made[1], made[0]]);
    expect(sorted.body.pagination.total).toBe(3);
    expect(
      ids(await list({ sort: 'miles', direction: 'asc', page: '2' })),
    ).toEqual([made[2]]);

    const visits = await list({
      column_filters: JSON.stringify({ purpose: { value: 'visit' } }),
    });
    expect(ids(visits)).toEqual([made[2], made[0]]);
    expect(visits.body.pagination.total).toBe(2);
    const big = await list({
      column_filters: JSON.stringify({ miles: { from: '50' } }),
    });
    expect(ids(big)).toEqual([made[2]]);

    for (const bad of <Record<string, string>[]>[
      { sort: 'userId' },
      { sort: 'miles', direction: 'sideways' },
      { column_filters: '{"user_id":{"value":"1"}}' },
      { column_filters: 'not json' },
    ]) {
      expect((await list(bad)).status).toBe(400);
    }
  });

  it('refuses deleting a customer that trips use (400 CUSTOMER_HAS_TRIPS) until the trips are gone', async () => {
    const owner = await createCustomer('M7 Mileage Delete');
    const vehicleId = await createVehicle('M7 Customer Guard');
    const trip = await createTrip({
      tripDate: '1990-05-05',
      vehicleId,
      miles: 4,
      customerId: owner,
      billable: true,
    });
    const refused = await api().delete(`/customers/${owner}`);
    expect(refused.status).toBe(400);
    expect(errorType(refused)).toBe('CUSTOMER_HAS_TRIPS');
    expect((await api().delete(`/ob/trips/${trip.id}`)).status).toBe(200);
    expect((await api().delete(`/customers/${owner}`)).status).toBe(200);
  });

  it('stores the ob_mileage settings', async () => {
    const put = await api().put('/ob/mileage-settings', {
      billableRatePerMile: 0.8,
    });
    expect(put.status).toBe(200);
    expect(put.body.billable_rate_per_mile).toBe(0.8);
    const get = await api().get('/ob/mileage-settings');
    expect(get.body.billable_rate_per_mile).toBe(0.8);
    const bad = await api().put('/ob/mileage-settings', {
      billableIncomeAccountId: 99999999,
    });
    expect(errorType(bad)).toBe('MILEAGE_ACCOUNT_INVALID');
    for (const billableRatePerMile of [0, -1, 1.23456, 1000000000]) {
      const badRate = await api().put('/ob/mileage-settings', {
        billableRatePerMile,
      });
      expect(badRate.status).toBe(400);
      expect(errorType(badRate)).toBe('MILEAGE_RATE_INVALID');
    }
    const cleared = await api().put('/ob/mileage-settings', {
      billableRatePerMile: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.billable_rate_per_mile).toBeNull();
  });

  it('lets a Mileage View role read trips and the report but not change them (403)', async () => {
    const vehicleId = await createVehicle('M7 Perm');
    await createRate('1988-01-01', 0.5);
    await createTrip({ tripDate: '1988-01-02', vehicleId, miles: 10 });

    const role = await api().post('/roles', {
      roleName: `M7 mileage viewer ${uniq()}`,
      roleDescription: 'View mileage only',
      permissions: [{ subject: 'Mileage', ability: 'View', value: true }],
    });
    expect(role.status).toBe(201);
    const email = faker.internet.email().toLowerCase();
    const password = 'StrongPassword123!';
    const invite = await request(app.getHttpServer())
      .patch('/invite')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send({ email, roleId: role.body.data.id });
    expect(invite.status).toBe(200);
    const systemKnex = app.get<Knex>(SystemKnexConnection);
    const token = await systemKnex('user_invites').where({ email }).first();
    await request(app.getHttpServer())
      .post(`/invite/accept/${token.token}`)
      .send({ firstName: 'Mileage', lastName: 'Viewer', password })
      .expect(201);
    await systemKnex('users').where({ email }).update({ verified: true });
    const signin = await request(app.getHttpServer())
      .post('/auth/signin')
      .send({ email, password });
    expect(signin.status).toBe(201);
    const as = (method: 'get' | 'post' | 'put' | 'delete', url: string) =>
      request(app.getHttpServer())
        [method](url)
        .set('organization-id', signin.body.organization_id)
        .set('Authorization', `Bearer ${signin.body.access_token}`);

    expect((await as('get', `/ob/trips?vehicle_id=${vehicleId}`)).status).toBe(
      200,
    );
    expect(
      (
        await as(
          'get',
          `/ob/reports/mileage-deduction?from_date=1988-01-01&to_date=1988-12-31&vehicle_id=${vehicleId}`,
        )
      ).status,
    ).toBe(200);
    const create = await as('post', '/ob/trips').send({
      tripDate: '1988-01-03',
      vehicleId,
      miles: 1,
      purposeType: 'business',
    });
    expect(create.status).toBe(403);
    expect((await as('post', '/ob/vehicles').send({ name: 'X' })).status).toBe(
      403,
    );
    expect(
      (
        await as('post', '/ob/mileage-rates').send({
          effectiveFrom: '1988-06-01',
          ratePerMile: 1,
        })
      ).status,
    ).toBe(403);
    expect(
      (await as('put', '/ob/mileage-settings').send({ billableRatePerMile: 1 }))
        .status,
    ).toBe(403);
  });
});
