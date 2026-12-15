import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

// Evenbooks M7.4a: custom fields (definitions, values, deletion, voids, non-posting).

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

// A year no other spec posts in: fixed-date specs stay at 2035 or lower and ob-report-schedules picks
// 2040-2074. The ledger check below reads only this year.
const YEAR = 2075 + Math.floor(Math.random() * 24);

const suffix = () => `${Date.now()}-${faker.string.alphanumeric(4)}`;

let customerId: number;
let vendorId: number;
let itemId: number;

const createInvoice = async (delivered = true, invoiceDate = '2026-03-01') => {
  const res = await authed(api().post('/sale-invoices')).send({
    customerId,
    invoiceDate,
    dueDate: invoiceDate,
    invoiceNo: `CF-${faker.string.uuid()}`,
    delivered,
    branchId: 1,
    warehouseId: 1,
    entries: [{ index: 1, itemId, quantity: 1, rate: 250 }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const createBill = async (billDate = '2026-03-02', dueDate = '2026-04-01') => {
  const res = await authed(api().post('/bills')).send({
    vendorId,
    billDate,
    dueDate,
    billNumber: `CF-${faker.string.alphanumeric(10)}`,
    open: true,
    branchId: 1,
    warehouseId: 1,
    entries: [{ index: 1, itemId, quantity: 1, rate: 120 }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

// Every field this run creates, so afterAll can deactivate them and later runs stay under the limit.
const createdFieldIds: number[] = [];
const createField = async (body: Record<string, unknown>) => {
  const res = await authed(api().post('/ob/custom-fields')).send(body);
  if (res.status === 201) createdFieldIds.push(res.body.id);
  return res;
};

const putValues = (type: string, id: number, values: unknown[]) =>
  authed(api().put(`/ob/custom-field-values/${type}/${id}`)).send({ values });

const getValues = async (type: string, id: number) => {
  const res = await authed(api().get(`/ob/custom-field-values/${type}/${id}`));
  expect(res.status).toBe(200);
  return res.body.fields as any[];
};

/**
 * The journal for this spec's own year. Other spec files run in parallel against the same organization and
 * post entries, so an org-wide trial balance can move between two reads. Only this spec posts in YEAR, so
 * this snapshot changes only if saving custom field values writes to the ledger.
 */
const ownYearJournal = async () => {
  const res = await authed(
    api().get(`/reports/journal?fromDate=${YEAR}-01-01&toDate=${YEAR}-12-31`),
  );
  expect(res.status).toBe(200);
  // The whole report on purpose, not just totals: contact names, transaction numbers and per-line amounts
  // must not change either.
  return res.body.data as any[];
};

/** Signs in a new user of this organization whose role has only `permissions`. */
const signInRestrictedUser = async (
  permissions: { subject: string; ability: string; value: boolean }[],
) => {
  const role = await authed(api().post('/roles')).send({
    roleName: `CF limited ${faker.string.alphanumeric(8)}`,
    roleDescription: 'Custom fields e2e: restricted role',
    permissions,
  });
  expect(role.status).toBe(201);
  const roleId = role.body.data?.id ?? role.body.id;
  const email = faker.internet.email().toLowerCase();
  const password = 'StrongPassword123!';
  await authed(api().patch('/invite')).send({ email, roleId }).expect(200);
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

describe('Evenbooks custom fields (e2e)', () => {
  let poField: number;
  let qtyField: number;
  let dateField: number;
  let repField: number;

  beforeAll(async () => {
    const customer = await authed(api().post('/customers')).send({
      displayName: `CF Customer ${suffix()}`,
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = customer.body.id;
    const vendor = await authed(api().post('/vendors')).send({
      displayName: `CF Vendor ${suffix()}`,
      currencyCode: 'USD',
    });
    vendorId = vendor.body.id;
    const item = await authed(api().post('/items')).send({
      name: `CF Service ${suffix()}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      costPrice: 100,
      sellPrice: 100,
    });
    itemId = parseInt(item.body.id, 10);
  });

  afterAll(async () => {
    for (const id of createdFieldIds) {
      await authed(api().post(`/ob/custom-fields/${id}/deactivate`));
    }
  });

  it('defines one field of each type', async () => {
    const s = suffix();
    const po = await createField({
      name: `PO number ${s}`,
      dataType: 'text',
      targets: [
        { entityType: 'SaleInvoice', printOnForm: true },
        { entityType: 'Bill' },
      ],
    });
    expect(po.status).toBe(201);
    expect(po.body.targets).toHaveLength(2);
    poField = po.body.id;

    qtyField = (
      await createField({
        name: `Crew size ${s}`,
        dataType: 'number',
        targets: [{ entityType: 'SaleInvoice' }],
      })
    ).body.id;
    dateField = (
      await createField({
        name: `Contract date ${s}`,
        dataType: 'date',
        targets: [{ entityType: 'Customer' }],
      })
    ).body.id;
    const rep = await createField({
      name: `Sales rep ${s}`,
      dataType: 'dropdown',
      options: ['North', 'South'],
      targets: [{ entityType: 'Customer' }, { entityType: 'SaleInvoice' }],
    });
    expect(rep.status).toBe(201);
    repField = rep.body.id;

    const list = await authed(api().get('/ob/custom-fields'));
    expect(list.status).toBe(200);
    expect(list.body.map((f: any) => f.id)).toEqual(
      expect.arrayContaining([poField, qtyField, dateField, repField]),
    );
  });

  it('refuses a duplicate active name and an unknown target', async () => {
    const list = await authed(api().get(`/ob/custom-fields/${poField}`));
    const dup = await createField({ name: list.body.name, dataType: 'text' });
    expect(dup.status).toBe(400);
    expect(JSON.stringify(dup.body)).toContain('CUSTOM_FIELD_NAME_TAKEN');
    const bad = await createField({
      name: `Bad ${suffix()}`,
      dataType: 'text',
      targets: [{ entityType: 'ManualJournal' }],
    });
    expect(bad.status).toBe(400);
  });

  it('round-trips values on an invoice, a bill and a customer without changing the ledger', async () => {
    const invoiceId = await createInvoice(true, `${YEAR}-03-01`);
    const billId = await createBill(`${YEAR}-03-02`, `${YEAR}-04-01`);
    const before = await ownYearJournal();
    // The snapshot holds this test's own posted invoice and bill, so it is not trivially empty.
    const posted = before.map((g) => `${g.transaction_type}:${g.reference_id}`);
    expect(posted).toEqual(
      expect.arrayContaining([`SaleInvoice:${invoiceId}`, `Bill:${billId}`]),
    );

    const inv = await putValues('SaleInvoice', invoiceId, [
      { fieldId: poField, value: 'PO-1001' },
      { fieldId: qtyField, value: '3.5' },
      { fieldId: repField, value: 'South' },
    ]);
    expect(inv.status).toBe(200);
    const bill = await putValues('Bill', billId, [
      { fieldId: poField, value: 'PO-2002' },
    ]);
    expect(bill.status).toBe(200);
    const cust = await putValues('Customer', customerId, [
      { fieldId: dateField, value: '2026-01-15' },
      { fieldId: repField, value: 'North' },
    ]);
    expect(cust.status).toBe(200);

    const invFields = await getValues('SaleInvoice', invoiceId);
    const byId = Object.fromEntries(invFields.map((f) => [f.field_id, f]));
    expect(byId[poField].value).toBe('PO-1001');
    expect(byId[poField].print_on_form).toBe(true);
    expect(byId[qtyField].value).toBe('3.5');
    expect(byId[repField].value).toBe('South');
    const custFields = await getValues('Customer', customerId);
    expect(custFields.find((f) => f.field_id === dateField).value).toBe(
      '2026-01-15',
    );

    const list = await authed(
      api().get(
        `/ob/custom-field-values?entity_type=SaleInvoice&ids=${invoiceId}`,
      ),
    );
    expect(list.status).toBe(200);
    expect(list.body.values[invoiceId][poField]).toBe('PO-1001');

    expect(await ownYearJournal()).toEqual(before);
  });

  it('rejects an unknown dropdown choice, a bad number and a field not used on the record type', async () => {
    const invoiceId = await createInvoice();
    const choice = await putValues('SaleInvoice', invoiceId, [
      { fieldId: repField, value: 'East' },
    ]);
    expect(choice.status).toBe(400);
    expect(JSON.stringify(choice.body)).toContain('CUSTOM_FIELD_VALUE_INVALID');
    const num = await putValues('SaleInvoice', invoiceId, [
      { fieldId: qtyField, value: 'twelve' },
    ]);
    expect(num.status).toBe(400);
    const cross = await putValues('SaleInvoice', invoiceId, [
      { fieldId: dateField, value: '2026-01-01' },
    ]);
    expect(cross.status).toBe(400);
    expect(JSON.stringify(cross.body)).toContain('CUSTOM_FIELD_NOT_APPLICABLE');
    const missing = await putValues('SaleInvoice', 999999999, [
      { fieldId: poField, value: 'x' },
    ]);
    expect(missing.status).toBe(404);
  });

  it('locks the data type once a value exists', async () => {
    const res = await authed(api().put(`/ob/custom-fields/${poField}`)).send({
      dataType: 'number',
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('CUSTOM_FIELD_TYPE_LOCKED');
    const rename = await authed(api().put(`/ob/custom-fields/${poField}`)).send(
      {
        name: `PO no. ${suffix()}`,
      },
    );
    expect(rename.status).toBe(200);
  });

  it('a deactivated field stays visible read-only on old records', async () => {
    const invoiceId = await createInvoice();
    await putValues('SaleInvoice', invoiceId, [
      { fieldId: qtyField, value: '2' },
    ]);
    const off = await authed(
      api().post(`/ob/custom-fields/${qtyField}/deactivate`),
    );
    expect(off.status).toBe(201);
    expect(off.body.active).toBe(false);

    const fields = await getValues('SaleInvoice', invoiceId);
    const qty = fields.find((f) => f.field_id === qtyField);
    expect(qty).toMatchObject({ value: '2', read_only: true });
    const write = await putValues('SaleInvoice', invoiceId, [
      { fieldId: qtyField, value: '5' },
    ]);
    expect(write.status).toBe(400);

    const fresh = await createInvoice();
    expect(
      (await getValues('SaleInvoice', fresh)).some(
        (f) => f.field_id === qtyField,
      ),
    ).toBe(false);

    const on = await authed(
      api().post(`/ob/custom-fields/${qtyField}/reactivate`),
    );
    expect(on.body.active).toBe(true);
  });

  it('deleting a draft invoice deletes its values; a voided invoice keeps them', async () => {
    const draftId = await createInvoice(false);
    await putValues('SaleInvoice', draftId, [
      { fieldId: poField, value: 'PO-DRAFT' },
    ]);
    const del = await authed(api().delete(`/sale-invoices/${draftId}`));
    expect(del.status).toBe(200);
    const after = await authed(
      api().get(
        `/ob/custom-field-values?entity_type=SaleInvoice&ids=${draftId}`,
      ),
    );
    expect(after.body.values[draftId]).toBeUndefined();

    const postedId = await createInvoice(true);
    await putValues('SaleInvoice', postedId, [
      { fieldId: poField, value: 'PO-VOID' },
    ]);
    const voided = await authed(
      api().post(`/sale-invoices/${postedId}/void`),
    ).send({ reason: 'Entered twice' });
    expect([200, 201]).toContain(voided.status);
    const kept = await getValues('SaleInvoice', postedId);
    expect(kept.find((f) => f.field_id === poField).value).toBe('PO-VOID');
    const write = await putValues('SaleInvoice', postedId, [
      { fieldId: poField, value: 'PO-AFTER-VOID' },
    ]);
    expect(write.status).toBe(400);
    expect(JSON.stringify(write.body)).toContain('DOCUMENT_VOIDED');
  });

  it('refuses a customer id written as a vendor', async () => {
    const field = await createField({
      name: `Vendor ref ${suffix()}`,
      dataType: 'text',
      targets: [{ entityType: 'Vendor' }],
    });
    expect(field.status).toBe(201);
    const res = await putValues('Vendor', customerId, [
      { fieldId: field.body.id, value: 'V-1' },
    ]);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).toContain('CUSTOM_FIELD_ENTITY_NOT_FOUND');
    const ok = await putValues('Vendor', vendorId, [
      { fieldId: field.body.id, value: 'V-1' },
    ]);
    expect(ok.status).toBe(200);
  });

  it('answers 403 when the role lacks the record ability or manage-custom-fields', async () => {
    const invoiceId = await createInvoice();
    const limited = await signInRestrictedUser([
      { subject: 'SaleInvoice', ability: 'View', value: true },
    ]);
    // View on invoices reads the values but cannot write them.
    const read = await limited(
      api().get(`/ob/custom-field-values/SaleInvoice/${invoiceId}`),
    );
    expect(read.status).toBe(200);
    const write = await limited(
      api().put(`/ob/custom-field-values/SaleInvoice/${invoiceId}`),
    ).send({ values: [{ fieldId: poField, value: 'PO-NOPE' }] });
    expect(write.status).toBe(403);
    // No ability on bills at all: not even a read.
    const billRead = await limited(
      api().get(`/ob/custom-field-values/Bill/${await createBill()}`),
    );
    expect(billRead.status).toBe(403);
    // Defining fields needs manage-custom-fields.
    const define = await limited(api().post('/ob/custom-fields')).send({
      name: `Nope ${suffix()}`,
      dataType: 'text',
    });
    expect(define.status).toBe(403);
  });

  it('refuses a value write on a document dated on or before the closing date unless overridden', async () => {
    const invoiceId = await createInvoice(true, '2001-01-10');
    const before = await authed(api().get('/closing-date'));
    expect(before.status).toBe(200);
    const prior = before.body.data ?? {};
    const set = await authed(api().put('/closing-date')).send({
      closingDate: '2001-01-31',
      mode: 'warn',
    });
    expect(set.status).toBe(200);
    try {
      const refused = await putValues('SaleInvoice', invoiceId, [
        { fieldId: poField, value: 'PO-CLOSED' },
      ]);
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('CLOSING_DATE_WARNING');

      const overridden = await authed(
        api().put(`/ob/custom-field-values/SaleInvoice/${invoiceId}`),
      )
        .set('x-closing-date-acknowledge', 'true')
        .send({ values: [{ fieldId: poField, value: 'PO-CLOSED' }] });
      expect(overridden.status).toBe(200);
      const fields = await getValues('SaleInvoice', invoiceId);
      expect(fields.find((f) => f.field_id === poField).value).toBe(
        'PO-CLOSED',
      );
    } finally {
      // Responses are snake_case on the wire.
      if (prior.closing_date) {
        await authed(api().put('/closing-date')).send({
          closingDate: prior.closing_date,
          mode: prior.mode,
        });
      } else {
        await authed(api().delete('/closing-date'));
      }
    }
    const after = await authed(api().get('/closing-date'));
    expect(after.body.data?.closing_date ?? null).toEqual(
      prior.closing_date ?? null,
    );
    expect(after.body.data?.mode ?? null).toEqual(prior.mode ?? null);
  });

  // Last: it fills the organization up to the limit, then deactivates what it made.
  it('refuses a 31st active field on create and on reactivate', async () => {
    const made: number[] = [];
    let limited: request.Response | undefined;
    for (let i = 0; i < 31 && !limited; i += 1) {
      const res = await createField({
        name: `Limit ${i} ${suffix()}`,
        dataType: 'text',
      });
      if (res.status === 201) made.push(res.body.id);
      else limited = res;
    }
    expect(limited?.status).toBe(400);
    expect(JSON.stringify(limited?.body)).toContain('CUSTOM_FIELD_LIMIT');
    expect(made.length).toBeGreaterThan(0);

    // Free one slot, take it with a new field, then reactivating the first is refused.
    const [first] = made;
    await authed(api().post(`/ob/custom-fields/${first}/deactivate`)).expect(
      201,
    );
    const filler = await createField({
      name: `Limit filler ${suffix()}`,
      dataType: 'text',
    });
    expect(filler.status).toBe(201);
    const reactivate = await authed(
      api().post(`/ob/custom-fields/${first}/reactivate`),
    );
    expect(reactivate.status).toBe(400);
    expect(JSON.stringify(reactivate.body)).toContain('CUSTOM_FIELD_LIMIT');

    for (const id of [...made, filler.body.id]) {
      await authed(api().post(`/ob/custom-fields/${id}/deactivate`));
    }
  });
});
