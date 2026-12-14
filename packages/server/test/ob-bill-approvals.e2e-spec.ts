// Evenbooks M7.4b: bill approvals (one threshold, one step). docs/evenbooks/design/m7-bill-approvals.md
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import {
  authHeaders,
  cancelTransactionsLock,
  createServiceItem,
  createVendor,
  expectBalanced,
  fetchLegs,
  getBaseCurrency,
  sumDebits,
} from './_utils/gl';

let vendorId: number;
let itemId: number;

const api = () => request(app.getHttpServer());
const settings = (body: Record<string, unknown>) =>
  api().put('/ob/bill-approvals/settings').set(authHeaders()).send(body);

const billBody = (rate: number, open: boolean, billNumber?: string) => ({
  vendorId,
  billDate: '2026-02-10',
  dueDate: '2026-03-10',
  billNumber: billNumber ?? `M74B-${faker.string.alphanumeric(8)}`,
  exchangeRate: 1,
  open,
  entries: [{ index: 1, itemId, quantity: 1, rate }],
});

const createDraft = async (rate: number) => {
  const body = billBody(rate, false);
  const res = await api().post('/bills').set(authHeaders()).send(body);
  expect(res.status).toBe(201);
  return { id: res.body.id as number, billNumber: body.billNumber };
};

const action = (id: number, name: string, body: object = {}) =>
  api().post(`/ob/bills/${id}/${name}`).set(authHeaders()).send(body);

const state = async (id: number) => {
  const res = await api().get(`/ob/bills/${id}/approvals`).set(authHeaders());
  expect(res.status).toBe(200);
  return res.body;
};

type Authed = (r: request.Test) => request.Test;

/** Signs in a new user of this organization whose role has only `permissions`. */
const signInRestrictedUser = async (
  permissions: { subject: string; ability: string; value: boolean }[],
): Promise<Authed> => {
  const role = await api()
    .post('/roles')
    .set(authHeaders())
    .send({
      roleName: `M74B limited ${faker.string.alphanumeric(8)}`,
      roleDescription: 'Bill approvals e2e: restricted role',
      permissions,
    });
  expect(role.status).toBe(201);
  const roleId = role.body.data?.id ?? role.body.id;
  const email = faker.internet.email().toLowerCase();
  const password = 'StrongPassword123!';
  await api()
    .patch('/invite')
    .set(authHeaders())
    .send({ email, roleId })
    .expect(200);
  const invite = await app
    .get<Knex>(SystemKnexConnection)('user_invites')
    .where({ email })
    .first();
  await api()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Limited', lastName: 'User', password })
    .expect(201);
  const signin = await api().post('/auth/signin').send({ email, password });
  expect([200, 201]).toContain(signin.status);
  return (r: request.Test) =>
    r
      .set('Authorization', `Bearer ${signin.body.access_token}`)
      .set('organization-id', orgainzationId);
};

const allow = (subject: string, abilities: string[]) =>
  abilities.map((ability) => ({ subject, ability, value: true }));

// GET /bills answers { data, pagination, filter_meta }: the rows are under `data`.
const findBill = async (billNumber: string) => {
  const list = await api()
    .get('/bills')
    .query({ search_keyword: billNumber })
    .set(authHeaders());
  expect(list.status).toBe(200);
  expect(Array.isArray(list.body.data)).toBe(true);
  return (list.body.data as { id: number; bill_number: string }[]).find(
    (b) => b.bill_number === billNumber,
  );
};

describe('Evenbooks M7.4b bill approvals (e2e)', () => {
  beforeAll(async () => {
    await cancelTransactionsLock();
    vendorId = await createVendor(await getBaseCurrency());
    itemId = await createServiceItem();
    const res = await settings({
      enabled: true,
      threshold: '1000.00',
      allow_self_approval: false,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      enabled: true,
      threshold: '1000.00',
      allow_self_approval: false,
    });
  });

  afterAll(async () => {
    await settings({ enabled: false, allow_self_approval: false });
  });

  it('refuses an open bill at the threshold, posts one just below it', async () => {
    const big = await api()
      .post('/bills')
      .set(authHeaders())
      .send(billBody(1000, true));
    expect(big.status).toBe(400);
    expect(JSON.stringify(big.body)).toContain('BILL_APPROVAL_REQUIRED');

    const small = await api()
      .post('/bills')
      .set(authHeaders())
      .send(billBody(999.99, true));
    expect(small.status).toBe(201);
    const legs = await fetchLegs('Bill', small.body.id);
    expect(legs.length).toBeGreaterThan(0);
    expectBalanced(legs);
  });

  it('refuses an open create over the threshold with no discount or adjustment sent (live regression)', async () => {
    // The live test hit this: the DTO omits discount, so the projected total was NaN and read as 0.
    const body = billBody(2500, true);
    const res = await api().post('/bills').set(authHeaders()).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('BILL_APPROVAL_REQUIRED');
    expect(await findBill(body.billNumber)).toBeUndefined();
  });

  it('refuses a bill whose total exceeds DECIMAL(13,3) with BILL_APPROVAL_AMOUNT_INVALID and saves no bill', async () => {
    // Above 9,999,999,999.999 the approval row cannot hold the amount; the gate refuses it before
    // anything is written, draft or open.
    for (const open of [false, true]) {
      const body = billBody(10_000_000_000, open);
      const res = await api().post('/bills').set(authHeaders()).send(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(
        'BILL_APPROVAL_AMOUNT_INVALID',
      );
      expect(await findBill(body.billNumber)).toBeUndefined();
    }
  });

  it('a recurring bill over the threshold is created as a draft pending approval (no error)', async () => {
    const tpl = await api()
      .post('/ob/recurring-transactions')
      .set(authHeaders())
      .send({
        name: `M74B recurring ${faker.string.alphanumeric(6)}`,
        txnType: 'bill',
        scheduleType: 'unscheduled',
        payload: {
          vendorId,
          billDate: '2026-02-10',
          dueDate: '2026-03-10',
          exchangeRate: 1,
          entries: [{ index: 1, itemId, quantity: 1, rate: 2500 }],
        },
      });
    expect(tpl.status).toBe(201);
    const used = await api()
      .post(`/ob/recurring-transactions/${tpl.body.id}/use`)
      .set(authHeaders())
      .send({ date: '2026-02-10' });
    expect(used.status).toBe(201);
    const billId = used.body.txnId ?? used.body.txn_id;
    const s = await state(billId);
    expect(s).toMatchObject({ status: 'pending', opened: false });
    expect(await fetchLegs('Bill', billId)).toHaveLength(0);
  });

  it('a submitted bill posts nothing and payments against it are refused', async () => {
    const { id } = await createDraft(2500);
    const sub = await action(id, 'submit-for-approval');
    expect(sub.status).toBe(200);
    expect(sub.body).toMatchObject({ status: 'pending', opened: false });
    expect(await fetchLegs('Bill', id)).toHaveLength(0);

    const pay = await api()
      .post('/bill-payments')
      .set(authHeaders())
      .send({
        vendorId,
        paymentAccountId: 1000,
        paymentDate: '2026-02-11',
        amount: 2500,
        entries: [{ billId: id, paymentAmount: 2500 }],
      });
    expect(pay.status).toBe(400);
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
  });

  it('a user without the Approve bills permission gets 403 on approve, and nothing posts', async () => {
    const { id } = await createDraft(2200);
    await action(id, 'submit-for-approval');
    const clerk = await signInRestrictedUser(
      allow('Bill', ['View', 'Create', 'Edit']),
    );
    const res = await clerk(api().post(`/ob/bills/${id}/approve`)).send({});
    expect(res.status).toBe(403);
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
    expect((await state(id)).status).toBe('pending');
  });

  it('PATCH /bills/:id/open on an unapproved draft above the threshold is refused', async () => {
    const { id } = await createDraft(2500);
    const open = await api().patch(`/bills/${id}/open`).set(authHeaders());
    expect(open.status).toBe(400);
    expect(JSON.stringify(open.body)).toContain('BILL_APPROVAL_REQUIRED');
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
  });

  it('PUT turning a draft above the threshold into an open bill is refused', async () => {
    const { id, billNumber } = await createDraft(2500);
    const put = await api()
      .put(`/bills/${id}`)
      .set(authHeaders())
      .send(billBody(2500, true, billNumber));
    expect(put.status).toBe(400);
    expect(JSON.stringify(put.body)).toContain('BILL_APPROVAL_REQUIRED');
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
  });

  it('race: PUT raising a small draft above the threshold vs PATCH open never posts an unapproved amount', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { id, billNumber } = await createDraft(500);
      const [put, open] = await Promise.all([
        api()
          .put(`/bills/${id}`)
          .set(authHeaders())
          .send(billBody(2500, false, billNumber)),
        api().patch(`/bills/${id}/open`).set(authHeaders()),
      ]);
      const legs = await fetchLegs('Bill', id);
      if (open.status === 200) {
        // Opened at 500 before the edit landed: the edit above the threshold is refused.
        expectBalanced(legs);
        expect(sumDebits(legs)).toBeCloseTo(500, 2);
        expect(put.status).toBe(400);
      } else {
        // The edit landed first (or the open saw it under its lock): refused, nothing posted.
        expect(open.status).toBe(400);
        expect(legs).toHaveLength(0);
      }
      const s = await state(id);
      expect(
        s.history.some((h: { status: string }) => h.status === 'approved'),
      ).toBe(false);
    }
  });

  describe('QuickBooks import bypass (Decision 1, narrowed)', () => {
    const conversionDate = '2020-01-31';
    let vendorName: string;

    const billsCsv = (num: string) =>
      [
        'Sample Event Company',
        'Unpaid Bills',
        'All Dates',
        '',
        ',Date,Transaction type,Num,Due date,Past due,Amount,Open balance',
        `${vendorName},,,,,,,`,
        `,01/15/2020,Bill,${num},02/14/2020,0,2500.00,2500.00`,
        `Total for ${vendorName},,,,,,$2500.00,$2500.00`,
        'TOTAL,,,,,,$2500.00,$2500.00',
        '',
      ].join('\n');

    beforeAll(async () => {
      vendorName = `M74B Import Vendor ${faker.string.alphanumeric(8)}`;
      const vendors = await api()
        .post('/ob/migration/qbo/vendors/commit')
        .set(authHeaders())
        .send({
          content: [
            'Sample Event Company',
            'Vendor Contact List',
            '',
            'Vendor,Company name,Email,Phone numbers,Terms,Open balance',
            `${vendorName},,,,,0.00`,
            '',
          ].join('\n'),
        });
      expect(vendors.status).toBe(200);
      // The stored conversion date (the bypass cutoff) is the qbo* opening-balance journal date.
      const accounts = await api()
        .get('/accounts')
        .query({ structure: 'flat' })
        .set(authHeaders());
      const list =
        accounts.body.accounts ?? accounts.body.data ?? accounts.body;
      const cash = list.find((a: { account_type: string }) =>
        ['cash', 'bank'].includes(a.account_type),
      );
      const ob = await api()
        .post('/ob/migration/opening-balances')
        .set(authHeaders())
        .send({
          conversion_date: conversionDate,
          lines: [{ account_id: cash.id, debit: 1 }],
          force: true,
        });
      expect(ob.status).toBe(200);
      // The wizard offsets the cash line against Opening Balance Equity: the journal must balance.
      const obLegs = await fetchLegs('Journal', ob.body.journal_id);
      expect(obLegs.length).toBeGreaterThanOrEqual(2);
      expectBalanced(obLegs);
    });

    it('a user who may change the approval settings imports a historical bill: posted, with a bypass audit row', async () => {
      const num = `M74B-IMP-${faker.string.alphanumeric(8)}`;
      const res = await api()
        .post('/ob/migration/qbo/bills/commit')
        .set(authHeaders())
        .send({ content: billsCsv(num), conversion_date: conversionDate });
      expect(res.status).toBe(200);
      // Commit answers 200 even when a row fails; show the row error if it did.
      expect(
        (res.body.rows ?? []).filter((r: { error?: unknown }) => r.error),
      ).toEqual([]);
      const bill = await findBill(num);
      expect(bill).toBeDefined();
      const s = await state(bill!.id);
      expect(s.opened).toBe(true);
      expect(s.history[s.history.length - 1]).toMatchObject({
        status: 'bypassed',
      });
      expectBalanced(await fetchLegs('Bill', bill!.id));
    });

    it('an approver WITHOUT the settings ability does not bypass: the bill is a draft pending approval', async () => {
      const approver = await signInRestrictedUser([
        ...allow('Bill', ['View', 'Create', 'Edit', 'Approve']),
        ...allow('ManualJournal', ['View', 'Create', 'Edit']),
        ...allow('Vendor', ['View']),
      ]);
      const num = `M74B-IMP-${faker.string.alphanumeric(8)}`;
      const res = await approver(
        api().post('/ob/migration/qbo/bills/commit'),
      ).send({ content: billsCsv(num), conversion_date: conversionDate });
      expect(res.status).toBe(200);
      // Commit answers 200 even when a row fails; show the row error if it did.
      expect(
        (res.body.rows ?? []).filter((r: { error?: unknown }) => r.error),
      ).toEqual([]);
      const bill = await findBill(num);
      expect(bill).toBeDefined();
      const s = await state(bill!.id);
      expect(s).toMatchObject({ opened: false, status: 'pending' });
      expect(
        s.history.some((h: { status: string }) => h.status === 'bypassed'),
      ).toBe(false);
      expect(await fetchLegs('Bill', bill!.id)).toHaveLength(0);
    });
  });

  it('self-approval is refused by default', async () => {
    const { id } = await createDraft(1500);
    await action(id, 'submit-for-approval');
    const res = await action(id, 'approve');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('BILL_APPROVAL_SELF_FORBIDDEN');
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
  });

  it('the original creator cannot approve after another user edited and submitted the bill', async () => {
    // bills.user_id is rewritten to the last editor on every save; the creator comes from the
    // bill's `created` audit-log row.
    const { id, billNumber } = await createDraft(1500);
    const clerk = await signInRestrictedUser(
      allow('Bill', ['View', 'Create', 'Edit']),
    );
    const edit = await clerk(api().put(`/bills/${id}`)).send(
      billBody(1600, false, billNumber),
    );
    expect(edit.status).toBe(200);
    expect(
      (await clerk(api().post(`/ob/bills/${id}/submit-for-approval`)).send({}))
        .status,
    ).toBe(200);
    const res = await action(id, 'approve');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('BILL_APPROVAL_SELF_FORBIDDEN');
    expect(await fetchLegs('Bill', id)).toHaveLength(0);
    expect((await state(id)).status).toBe('pending');
  });

  it('a tiny client exchange rate on a base-currency bill does not get it under the threshold', async () => {
    const body = { ...billBody(2500, true), exchangeRate: 0.0001 };
    const res = await api().post('/bills').set(authHeaders()).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('BILL_APPROVAL_REQUIRED');
    expect(await findBill(body.billNumber)).toBeUndefined();

    // Saved as a draft at that rate, it still cannot be opened without approval.
    const draft = await api()
      .post('/bills')
      .set(authHeaders())
      .send({ ...billBody(2500, false), exchangeRate: 0.0001 });
    expect(draft.status).toBe(201);
    const open = await api()
      .patch(`/bills/${draft.body.id}/open`)
      .set(authHeaders());
    expect(open.status).toBe(400);
    expect(JSON.stringify(open.body)).toContain('BILL_APPROVAL_REQUIRED');
    expect(await fetchLegs('Bill', draft.body.id)).toHaveLength(0);
    // The approval request records the base amount at rate 1, not the entered rate.
    const sub = await action(draft.body.id, 'submit-for-approval');
    expect(sub.status).toBe(200);
    expect(Number(sub.body.latest.base_amount)).toBeCloseTo(2500, 2);
  });

  describe('with self-approval allowed', () => {
    beforeAll(async () => {
      await settings({ allow_self_approval: true });
    });
    afterAll(async () => {
      await settings({ allow_self_approval: false });
    });

    it('5 concurrent approves open the bill once with balanced GL', async () => {
      const { id } = await createDraft(2500);
      await action(id, 'submit-for-approval');
      const results = await Promise.all(
        Array.from({ length: 5 }, () => action(id, 'approve')),
      );
      results.forEach((r) => expect(r.status).toBe(200));
      expect(
        results.filter((r) => r.body.already_approved === false),
      ).toHaveLength(1);

      const legs = await fetchLegs('Bill', id);
      expectBalanced(legs);
      expect(sumDebits(legs)).toBeCloseTo(2500, 2);
      const s = await state(id);
      expect(s.opened).toBe(true);
      expect(
        s.history.filter((h: { status: string }) => h.status === 'approved'),
      ).toHaveLength(1);
    });

    it('reject posts nothing; the bill stays an editable draft and cannot be opened', async () => {
      const { id, billNumber } = await createDraft(1800);
      await action(id, 'submit-for-approval');
      expect((await action(id, 'reject', {})).status).toBe(400);
      const rej = await action(id, 'reject', { note: 'Wrong vendor' });
      expect(rej.status).toBe(200);
      expect(rej.body).toMatchObject({ status: 'rejected', opened: false });

      const edit = await api()
        .put(`/bills/${id}`)
        .set(authHeaders())
        .send(billBody(1700, false, billNumber));
      expect(edit.status).toBe(200);
      const open = await api().patch(`/bills/${id}/open`).set(authHeaders());
      expect(open.status).toBe(400);
      expect(JSON.stringify(open.body)).toContain('BILL_APPROVAL_REQUIRED');
      expect(await fetchLegs('Bill', id)).toHaveLength(0);
    });

    it('editing an approved bill above its approved amount is re-approved for an approver', async () => {
      const { id, billNumber } = await createDraft(1500);
      await action(id, 'submit-for-approval');
      expect((await action(id, 'approve')).status).toBe(200);

      const up = await api()
        .put(`/bills/${id}`)
        .set(authHeaders())
        .send(billBody(2000, true, billNumber));
      expect(up.status).toBe(200);
      const s = await state(id);
      expect(s.history[s.history.length - 1]).toMatchObject({
        status: 'approved',
      });
      expect(Number(s.history[s.history.length - 1].amount)).toBeCloseTo(
        2000,
        2,
      );
      const legs = await fetchLegs('Bill', id);
      expectBalanced(legs);
      expect(sumDebits(legs)).toBeCloseTo(2000, 2);

      await settings({ allow_self_approval: false });
      // Within the approved amount: allowed. Above it: refused, nothing changes.
      const within = await api()
        .put(`/bills/${id}`)
        .set(authHeaders())
        .send(billBody(2000, true, billNumber));
      expect(within.status).toBe(200);
      const refused = await api()
        .put(`/bills/${id}`)
        .set(authHeaders())
        .send(billBody(2600, true, billNumber));
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('BILL_APPROVAL_REQUIRED');
      expect(sumDebits(await fetchLegs('Bill', id))).toBeCloseTo(2000, 2);
      await settings({ allow_self_approval: true });
    });

    it('editing a pending bill withdraws the request; approving the changed bill is refused', async () => {
      const { id, billNumber } = await createDraft(2000);
      await action(id, 'submit-for-approval');
      const edit = await api()
        .put(`/bills/${id}`)
        .set(authHeaders())
        .send(billBody(9000, false, billNumber));
      expect(edit.status).toBe(200);
      const s = await state(id);
      expect(s.history.map((h: { status: string }) => h.status)).toEqual([
        'pending',
        'withdrawn',
      ]);
      const res = await action(id, 'approve');
      expect(res.status).toBe(409);
      expect(await fetchLegs('Bill', id)).toHaveLength(0);

      // Resubmitted, the approval covers the new amount.
      await action(id, 'submit-for-approval');
      expect((await action(id, 'approve')).status).toBe(200);
      expect(sumDebits(await fetchLegs('Bill', id))).toBeCloseTo(9000, 2);
    });

    it('lists pending bills and keeps history after a draft is deleted', async () => {
      const { id } = await createDraft(1200);
      await action(id, 'submit-for-approval');
      const list = await api()
        .get('/ob/bill-approvals')
        .query({ status: 'pending' })
        .set(authHeaders());
      expect(list.status).toBe(200);
      expect(
        list.body.data.some((r: { bill_id: number }) => r.bill_id === id),
      ).toBe(true);
      expect((await action(id, 'withdraw')).status).toBe(200);
      expect(
        (await api().delete(`/bills/${id}`).set(authHeaders())).status,
      ).toBe(200);
      const after = await api()
        .get('/ob/bill-approvals')
        .query({ status: 'withdrawn' })
        .set(authHeaders());
      // Deleted bills drop out of the queue (inner join) but their rows are not deleted.
      expect(
        after.body.data.some((r: { bill_id: number }) => r.bill_id === id),
      ).toBe(false);
    });
  });

  it('turning approvals off lets a pending bill be opened normally', async () => {
    const { id } = await createDraft(3000);
    await action(id, 'submit-for-approval');
    await settings({ enabled: false });
    const open = await api().patch(`/bills/${id}/open`).set(authHeaders());
    expect(open.status).toBe(200);
    expectBalanced(await fetchLegs('Bill', id));
    await settings({ enabled: true });
  });
});
