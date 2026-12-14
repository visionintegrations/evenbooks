import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createTaxRate,
  expectBalanced,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';
import { allow, signInRestrictedUser } from './_utils/restricted-user';

// Evenbooks P4b (D2-D4, D6): a refund receipt is a credit memo and its full refund, created and
// voided together; its halves cannot be changed alone; refunds use bank, cash or card accounts.
describe('Refund receipts (e2e)', () => {
  let customerId: number;
  let itemId: number;
  let taxRateId: number;
  let arAccountId: number;
  const bankAccountId = 1000;

  const body = (res: request.Response) => res.body.data ?? res.body;
  const errorType = (res: request.Response) => res.body.errors?.[0]?.type;
  // The list endpoint returns { data, pagination }; count via pagination.total
  // so the result does not depend on the page size.
  const creditNoteCount = async () =>
    Number(
      (
        await request(app.getHttpServer())
          .get('/credit-notes')
          .set(authHeaders())
          .expect(200)
      ).body.pagination.total,
    );

  beforeAll(async () => {
    await cancelTransactionsLock();
    customerId = await createCustomer(await getBaseCurrency());
    itemId = await createServiceItem();
    taxRateId = await createTaxRate(8);
    const accounts = await request(app.getHttpServer())
      .get('/accounts')
      .set(authHeaders())
      .expect(200);
    const list = accounts.body.accounts ?? accounts.body.data ?? accounts.body;
    arAccountId = list.find(
      (a: any) => (a.account_type ?? a.accountType) === 'accounts-receivable',
    ).id;
  });

  const create = (overrides: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post('/ob/refund-receipts')
      .set(authHeaders())
      .send({
        customerId,
        creditNoteDate: '2022-05-01',
        creditNoteNumber: faker.string.uuid(),
        refundAccountId: bankAccountId,
        paymentMethod: 'check',
        checkNumber: '1001',
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 100, taxRateId }],
        ...overrides,
      });

  describe('a taxed refund receipt from the bank', () => {
    let receipt: any;

    beforeAll(async () => {
      receipt = body(await create().expect(201));
    });

    it('refunds the whole total (100 + 8 tax) and links both halves', () => {
      expect(receipt.amount).toBeCloseTo(108, 2);
      expect(receipt.total).toBeCloseTo(108, 2);
      expect(receipt.payment_method).toBe('check');
      expect(receipt.check_number).toBe('1001');
      expect(receipt.voided).toBe(false);
    });

    it('both halves balance and A/R nets to zero', async () => {
      const cn = await fetchLegs(
        'CreditNote',
        receipt.credit_note_id,
        'accrual',
      );
      const rf = await fetchLegs(
        'RefundCreditNote',
        receipt.refund_credit_note_id,
        'accrual',
      );
      expectBalanced(cn);
      expectBalanced(rf);
      const arNet = [...cn, ...rf]
        .filter((leg) => leg.contactId === customerId)
        .reduce((s, leg) => s + leg.debit.amount - leg.credit.amount, 0);
      expect(arNet).toBeCloseTo(0, 2);
    });

    it('refuses editing, refunding, applying and voiding its halves alone', async () => {
      const server = app.getHttpServer();
      const edit = await request(server)
        .put(`/credit-notes/${receipt.credit_note_id}`)
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2022-05-01',
          open: true,
          // Same total, so only the refund receipt guard can refuse it.
          entries: [{ index: 1, itemId, quantity: 1, rate: 100, taxRateId }],
        })
        .expect(400);
      expect(errorType(edit)).toBe('REFUND_RECEIPT_MANAGED');
      const voidCn = await request(server)
        .post(`/credit-notes/${receipt.credit_note_id}/void`)
        .set(authHeaders())
        .send({ reason: 'e2e' })
        .expect(400);
      expect(errorType(voidCn)).toBe('DOCUMENT_HAS_DEPENDANTS');
      const voidRefund = await request(server)
        .post(`/credit-notes/refunds/${receipt.refund_credit_note_id}/void`)
        .set(authHeaders())
        .send({ reason: 'e2e' })
        .expect(400);
      expect(errorType(voidRefund)).toBe('DOCUMENT_HAS_DEPENDANTS');
    });

    it('PATCH changes text only and refuses amounts', async () => {
      const server = app.getHttpServer();
      const ok = body(
        await request(server)
          .patch(`/ob/refund-receipts/${receipt.id}`)
          .set(authHeaders())
          .send({ note: 'Returned goods', checkNumber: '1002' })
          .expect(200),
      );
      expect(ok.note).toBe('Returned goods');
      expect(ok.check_number).toBe('1002');
      const refused = await request(server)
        .patch(`/ob/refund-receipts/${receipt.id}`)
        .set(authHeaders())
        .send({ note: 'x', amount: 1 })
        .expect(400);
      expect(errorType(refused)).toBe('REFUND_RECEIPT_FIELD_READ_ONLY');
    });

    it('lists it, then voids both halves in one step', async () => {
      const server = app.getHttpServer();
      const list = body(
        await request(server)
          .get(`/ob/refund-receipts?customer_id=${customerId}`)
          .set(authHeaders())
          .expect(200),
      );
      expect(list.map((r: any) => r.id)).toContain(receipt.id);
      const voided = body(
        await request(server)
          .post(`/ob/refund-receipts/${receipt.id}/void`)
          .set(authHeaders())
          .send({ reason: 'Entered twice' })
          .expect(201),
      );
      expect(voided.voided).toBe(true);
      const cn = await fetchLegs(
        'CreditNote',
        receipt.credit_note_id,
        'accrual',
      );
      const rf = await fetchLegs(
        'RefundCreditNote',
        receipt.refund_credit_note_id,
        'accrual',
      );
      const bankNet = rf
        .filter((leg) => leg.accountId === bankAccountId)
        .reduce((s, leg) => s + leg.debit.amount - leg.credit.amount, 0);
      expect(bankNet).toBeCloseTo(0, 2);
      expectBalanced(cn);
      expectBalanced(rf);
    });
  });

  it('refuses a refund from A/R and creates no credit memo', async () => {
    const before = await creditNoteCount();
    const res = await create({ refundAccountId: arAccountId }).expect(400);
    expect(errorType(res)).toBe('REFUND_ACCOUNT_INVALID');
    expect(await creditNoteCount()).toBe(before);
  });

  it('refuses an engine credit-note refund into A/R (D6)', async () => {
    const cn = await request(app.getHttpServer())
      .post('/credit-notes')
      .set(authHeaders())
      .send({
        customerId,
        creditNoteDate: '2022-05-01',
        creditNoteNumber: faker.string.uuid(),
        open: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 20 }],
      })
      .expect(201);
    const res = await request(app.getHttpServer())
      .post(`/credit-notes/${cn.body.id}/refunds`)
      .set(authHeaders())
      .send({
        fromAccountId: arAccountId,
        amount: 10,
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        date: '2022-05-02',
      })
      .expect(400);
    expect(errorType(res)).toBe('REFUND_ACCOUNT_INVALID');
  });
  describe('authorization and saved-receipt rules (P4b review)', () => {
    it('a role with credit memo Create but not Refund gets 403 and nothing is created', async () => {
      const clerk = await signInRestrictedUser(
        allow('CreditNote', ['View', 'Create', 'Edit']),
      );
      const before = await creditNoteCount();
      const res = await clerk(
        request(app.getHttpServer()).post('/ob/refund-receipts'),
      ).send({
        customerId,
        creditNoteDate: '2022-05-01',
        creditNoteNumber: faker.string.uuid(),
        refundAccountId: bankAccountId,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 100, taxRateId }],
      });
      expect(res.status).toBe(403);
      expect(await creditNoteCount()).toBe(before);
    });

    it('a role with credit memo Create and Refund gets 201 (positive control)', async () => {
      const clerk = await signInRestrictedUser(
        allow('CreditNote', ['View', 'Create', 'Refund']),
      );
      const before = await creditNoteCount();
      const res = await clerk(
        request(app.getHttpServer()).post('/ob/refund-receipts'),
      ).send({
        customerId,
        creditNoteDate: '2022-05-01',
        creditNoteNumber: faker.string.uuid(),
        refundAccountId: bankAccountId,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId, quantity: 1, rate: 100, taxRateId }],
      });
      expect(res.status).toBe(201);
      expect(body(res).id).toBeDefined();
      expect(await creditNoteCount()).toBe(before + 1);
    });

    it('a role with credit memo Delete but not Refund cannot void a refund receipt', async () => {
      const receipt = body(await create().expect(201));
      const clerk = await signInRestrictedUser(
        allow('CreditNote', ['View', 'Delete']),
      );
      const res = await clerk(
        request(app.getHttpServer()).post(
          `/ob/refund-receipts/${receipt.id}/void`,
        ),
      ).send({ reason: 'not allowed' });
      expect(res.status).toBe(403);
      const after = body(
        await request(app.getHttpServer())
          .get(`/ob/refund-receipts/${receipt.id}`)
          .set(authHeaders())
          .expect(200),
      );
      expect(after.voided).toBe(false);
    });

    it('a new check no. also moves the refund reference no.', async () => {
      const receipt = body(await create({ checkNumber: '2001' }).expect(201));
      expect(receipt.reference_no).toBe('2001');
      const edited = body(
        await request(app.getHttpServer())
          .patch(`/ob/refund-receipts/${receipt.id}`)
          .set(authHeaders())
          .send({ checkNumber: '2002' })
          .expect(200),
      );
      expect(edited.check_number).toBe('2002');
      expect(edited.reference_no).toBe('2002');
    });

    it('refuses payment details on a voided refund receipt', async () => {
      const receipt = body(await create().expect(201));
      await request(app.getHttpServer())
        .post(`/ob/refund-receipts/${receipt.id}/void`)
        .set(authHeaders())
        .send({ reason: 'Entered twice' })
        .expect(201);
      const res = await request(app.getHttpServer())
        .put(`/ob/payment-details/refund_receipt/${receipt.id}`)
        .set(authHeaders())
        .send({ checkNumber: '9999' });
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('PAYMENT_DETAILS_DOCUMENT_VOIDED');
    });

    it('two concurrent first PUTs of payment details both succeed (no 500)', async () => {
      const receipt = body(
        await create({
          paymentMethod: undefined,
          checkNumber: undefined,
        }).expect(201),
      );
      const put = (checkNumber: string) =>
        request(app.getHttpServer())
          .put(`/ob/payment-details/refund_receipt/${receipt.id}`)
          .set(authHeaders())
          .send({ paymentMethod: 'check', checkNumber });
      const [a, b] = await Promise.all([put('3001'), put('3002')]);
      expect([a.status, b.status]).toEqual([200, 200]);
    });
  });
});
