import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  getBaseCurrency,
} from './_utils/gl';
import { allow, signInRestrictedUser } from './_utils/restricted-user';

describe('Credit Note Refunds (e2e)', () => {
  it('/credit-notes/:creditNoteId/refunds (GET)', () => {
    return request(app.getHttpServer())
      .get('/credit-notes/1/refunds')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .expect(200);
  });

  // Evenbooks: voiding a refund needs CreditNote Refund (as creating or deleting one does)
  // as well as the void's CreditNote Delete.
  describe('POST /credit-notes/refunds/:id/void permissions', () => {
    let refundId: number;

    const body = (res: request.Response) => res.body.data ?? res.body;
    const voidRefund = () =>
      request(app.getHttpServer())
        .post(`/credit-notes/refunds/${refundId}/void`)
        .send({ reason: 'e2e' });
    const refundAmount = async () =>
      Number(
        body(
          await request(app.getHttpServer())
            .get(`/credit-notes/refunds/${refundId}`)
            .set(authHeaders())
            .expect(200),
        ).amount,
      );

    beforeAll(async () => {
      await cancelTransactionsLock();
      const customerId = await createCustomer(await getBaseCurrency());
      const itemId = await createServiceItem();
      const cn = await request(app.getHttpServer())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2022-03-01',
          creditNoteNumber: faker.string.uuid(),
          open: true,
          branchId: 1,
          warehouseId: 1,
          entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
        })
        .expect(201);
      const refund = await request(app.getHttpServer())
        .post(`/credit-notes/${body(cn).id}/refunds`)
        .set(authHeaders())
        .send({
          fromAccountId: 1000,
          amount: 50,
          exchangeRate: 1,
          referenceNo: faker.string.uuid(),
          date: '2022-03-02',
        })
        .expect(201);
      refundId = body(refund).id;
    });

    it('refuses a role with CreditNote View and Delete but not Refund', async () => {
      const authed = await signInRestrictedUser(
        allow('CreditNote', ['View', 'Delete']),
      );
      await authed(voidRefund()).expect(403);
      expect(await refundAmount()).toBeCloseTo(50, 2);
    });

    it('lets a role with CreditNote View, Delete and Refund void it', async () => {
      const authed = await signInRestrictedUser(
        allow('CreditNote', ['View', 'Delete', 'Refund']),
      );
      const res = await authed(voidRefund());
      expect(res.status).toBeGreaterThanOrEqual(200);
      expect(res.status).toBeLessThan(300);
    });
  });
});
