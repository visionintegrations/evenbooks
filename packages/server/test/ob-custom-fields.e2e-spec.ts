import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks M7.4a: custom fields (definitions, values, deletion, voids, non-posting).

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const suffix = () => `${Date.now()}-${faker.string.alphanumeric(4)}`;

let customerId: number;
let vendorId: number;
let itemId: number;

const createInvoice = async (delivered = true) => {
  const res = await authed(api().post('/sale-invoices')).send({
    customerId,
    invoiceDate: '2026-03-01',
    dueDate: '2026-03-31',
    invoiceNo: `CF-${faker.string.uuid()}`,
    delivered,
    branchId: 1,
    warehouseId: 1,
    entries: [{ index: 1, itemId, quantity: 1, rate: 250 }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const createBill = async () => {
  const res = await authed(api().post('/bills')).send({
    vendorId,
    billDate: '2026-03-02',
    dueDate: '2026-04-01',
    billNumber: `CF-${faker.string.alphanumeric(10)}`,
    open: true,
    branchId: 1,
    warehouseId: 1,
    entries: [{ index: 1, itemId, quantity: 1, rate: 120 }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const createField = (body: Record<string, unknown>) =>
  authed(api().post('/ob/custom-fields')).send(body);

const putValues = (type: string, id: number, values: unknown[]) =>
  authed(api().put(`/ob/custom-field-values/${type}/${id}`)).send({ values });

const getValues = async (type: string, id: number) => {
  const res = await authed(api().get(`/ob/custom-field-values/${type}/${id}`));
  expect(res.status).toBe(200);
  return res.body.fields as any[];
};

const trialBalance = async () => {
  const res = await authed(
    api().get(
      '/reports/trial-balance-sheet?fromDate=2000-01-01&toDate=2099-12-31',
    ),
  );
  expect(res.status).toBe(200);
  return JSON.stringify(res.body.data);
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
    const invoiceId = await createInvoice();
    const billId = await createBill();
    const before = await trialBalance();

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

    expect(await trialBalance()).toBe(before);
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
});
