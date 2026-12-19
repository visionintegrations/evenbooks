import type { Knex } from 'knex';
import { faker } from '@faker-js/faker';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { app, orgainzationId } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  expectBalanced,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

const DAY = '2023-01-01';
const LATER = '2023-02-01';

/** Runs work against the tenant database of the e2e company. */
const withTenant = <T>(work: (knex: Knex) => Promise<T>): Promise<T> => {
  const cls = app.get(ClsService);
  const tenantKnex = app.get<() => Knex>(TENANCY_DB_CONNECTION);
  return cls.run(async () => {
    cls.set('organizationId', orgainzationId);
    await cls.resolveProxyProviders();
    return work(tenantKnex());
  });
};

const send = (
  method: 'post' | 'put' | 'delete',
  path: string,
  body: Record<string, any> = {},
) => request(app.getHttpServer())[method](path).set(authHeaders()).send(body);

const create = async (path: string, body: Record<string, any>) => {
  const res = await send('post', path, body).expect(201);
  return parseInt(res.body.id, 10);
};

const voidDocument = (path: string, id: number) =>
  send('post', `${path}/${id}/void`, { reason: 'Draft stock test' }).expect(
    (res) => expect(res.status).toBeLessThan(300),
  );

const no = () => faker.string.alphanumeric(12);
const location = { branchId: 1, warehouseId: 1 };

const createStockItem = () =>
  create('/items', {
    name: `Draft stock ${no()}`,
    type: 'inventory',
    sellable: true,
    purchasable: true,
    sellAccountId: 1026,
    costAccountId: 1019,
    inventoryAccountId: 1007,
    costPrice: 10,
    sellPrice: 100,
  });

/** The signed stock movements of a document. */
const movements = (type: string, id: number) =>
  withTenant(async (knex) => {
    const [rows] = await knex.raw(
      "SELECT IF(DIRECTION = 'IN', QUANTITY, -QUANTITY) AS Q FROM INVENTORY_TRANSACTIONS WHERE TRANSACTION_TYPE = ? AND TRANSACTION_ID = ? ORDER BY ID",
      [type, id],
    );
    return rows.map((row: any) => Number(Object.values(row)[0]));
  });

const onHand = (itemId: number) =>
  withTenant(async (knex) => {
    const [rows] = await knex.raw(
      'SELECT COALESCE(QUANTITY_ON_HAND, 0) AS Q FROM ITEMS WHERE ID = ?',
      [itemId],
    );
    return Number(Object.values(rows[0])[0]);
  });

describe('Draft stock and used credits (e2e)', () => {
  let customerId: number;
  let otherCustomerId: number;
  let vendorId: number;
  let otherVendorId: number;
  let serviceItemId: number;
  let otherAccountItemId: number;

  beforeAll(async () => {
    await cancelTransactionsLock();
    const currency = await getBaseCurrency();
    customerId = await createCustomer(currency);
    otherCustomerId = await createCustomer(currency);
    vendorId = await createVendor(currency);
    otherVendorId = await createVendor(currency);
    serviceItemId = await createServiceItem();
    const otherAccount = (type: string, used: number) =>
      withTenant(async (knex) => {
        const [rows] = await knex.raw(
          'SELECT ID FROM ACCOUNTS WHERE ACCOUNT_TYPE = ? AND ID <> ? LIMIT 1',
          [type, used],
        );
        return Number(Object.values(rows[0])[0]);
      });
    otherAccountItemId = await create('/items', {
      name: `Other account ${no()}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: await otherAccount('income', 1026),
      costAccountId: await otherAccount('expense', 1019),
      costPrice: 100,
      sellPrice: 100,
    });
  });

  describe('inventory adjustment', () => {
    const body = (itemId: number, quantity: number, extra = {}) => ({
      date: DAY,
      type: 'increment',
      adjustmentAccountId: 1001,
      reason: 'Draft stock test',
      referenceNo: no(),
      itemId,
      quantity,
      cost: 10,
      publish: false,
      ...location,
      ...extra,
    });
    const createAdjustment = (itemId: number, quantity: number, extra = {}) =>
      create('/inventory-adjustments/quick', body(itemId, quantity, extra));

    const expectState = async (id: number, itemId: number, stock: number) => {
      const type = 'InventoryAdjustment';
      expect(await movements(type, id)).toEqual(stock ? [stock] : []);
      expect(await onHand(itemId)).toEqual(stock);
      const accrual = await fetchLegs(type, id, 'accrual');
      expect(accrual).toHaveLength(stock ? 2 : 0);
      if (stock) expectBalanced(accrual);
    };

    /** Gives a draft the stock rows older versions wrote for it. */
    const addLegacyStock = (id: number, itemId: number, quantity: number) =>
      withTenant(async (knex) => {
        await knex.raw(
          "INSERT INTO INVENTORY_TRANSACTIONS (DATE, DIRECTION, ITEM_ID, QUANTITY, RATE, TRANSACTION_TYPE, TRANSACTION_ID, COST_ACCOUNT_ID) VALUES (?, 'IN', ?, ?, 10, 'InventoryAdjustment', ?, 1001)",
          [DAY, itemId, quantity, id],
        );
        await knex.raw('UPDATE ITEMS SET QUANTITY_ON_HAND = ? WHERE ID = ?', [
          quantity,
          itemId,
        ]);
      });

    it('a draft has no stock or ledger effect until it is published', async () => {
      const itemId = await createStockItem();
      const id = await createAdjustment(itemId, 4);
      await expectState(id, itemId, 0);

      await send('put', `/inventory-adjustments/${id}`, body(itemId, 6)).expect(
        200,
      );
      await expectState(id, itemId, 0);

      await send('put', `/inventory-adjustments/${id}/publish`).expect(200);
      await expectState(id, itemId, 6);
    });

    it('publishing through an edit writes the stock once', async () => {
      const itemId = await createStockItem();
      const id = await createAdjustment(itemId, 4);
      await send(
        'put',
        `/inventory-adjustments/${id}`,
        body(itemId, 7, { publish: true }),
      ).expect(200);
      await expectState(id, itemId, 7);
    });

    it('editing and voiding a published one leave stock and ledger right', async () => {
      const itemId = await createStockItem();
      const id = await createAdjustment(itemId, 4, { publish: true });
      await expectState(id, itemId, 4);

      await send('put', `/inventory-adjustments/${id}`, body(itemId, 9)).expect(
        200,
      );
      await expectState(id, itemId, 9);

      // A posted document is voided, the API refuses to delete it.
      await send('delete', `/inventory-adjustments/${id}`).expect(400);
      await voidDocument('/inventory-adjustments', id);
      expect(await movements('InventoryAdjustment', id)).toEqual([]);
      expect(await onHand(itemId)).toBe(0);
      const legs = await fetchLegs('InventoryAdjustment', id, 'accrual');
      const net: Record<number, number> = {};
      legs.forEach(({ accountId, debit, credit }) => {
        net[accountId] =
          (net[accountId] ?? 0) + Number(debit.amount) - Number(credit.amount);
      });
      expect(Object.values(net)).toEqual([0, 0]);
    });

    it('a draft decrease is taken from the stock when published', async () => {
      const itemId = await createStockItem();
      const id = await createAdjustment(itemId, 2, { type: 'decrement' });
      expect(await onHand(itemId)).toEqual(0);

      await createAdjustment(itemId, 5, { publish: true });
      await send('put', `/inventory-adjustments/${id}/publish`).expect(200);
      expect(await movements('InventoryAdjustment', id)).toEqual([-2]);
      expect(await onHand(itemId)).toEqual(3);
    });

    it.each(['publish', 'edit', 'delete'])(
      'repairs a draft that already has stock rows on %s',
      async (action) => {
        const itemId = await createStockItem();
        const id = await createAdjustment(itemId, 4);
        await withTenant((knex) =>
          knex.raw(
            "DELETE FROM INVENTORY_TRANSACTIONS WHERE TRANSACTION_TYPE = 'InventoryAdjustment' AND TRANSACTION_ID = ?",
            [id],
          ),
        );
        await addLegacyStock(id, itemId, 4);
        expect(await onHand(itemId)).toEqual(4);

        const path = `/inventory-adjustments/${id}`;
        if (action === 'publish') {
          await send('put', `${path}/publish`).expect(200);
        } else if (action === 'edit') {
          await send('put', path, body(itemId, 5)).expect(200);
        } else {
          await send('delete', path).expect(200);
        }
        await expectState(id, itemId, action === 'publish' ? 4 : 0);
      },
    );
  });

  const creditNote = (entries: Record<string, any>[], extra = {}) => ({
    customerId,
    creditNoteDate: DAY,
    creditNoteNumber: no(),
    entries,
    ...location,
    ...extra,
  });
  const vendorCredit = (entries: Record<string, any>[], extra = {}) => ({
    vendorId,
    exchangeRate: 1,
    vendorCreditDate: DAY,
    vendorCreditNumber: no(),
    entries,
    ...location,
    ...extra,
  });
  const line = (rate: number, itemId = serviceItemId, quantity = 1) => ({
    index: 1,
    itemId,
    quantity,
    rate,
  });

  describe('credit note stock', () => {
    it.each([100, 0])(
      'follows an open one with rate %d, never a draft',
      async (rate) => {
        const itemId = await createStockItem();
        const entries = [line(rate, itemId, 3)];

        const draftId = await create('/credit-notes', creditNote(entries));
        expect(await movements('CreditNote', draftId)).toEqual([]);
        await send('put', `/credit-notes/${draftId}/open`).expect(200);
        expect(await movements('CreditNote', draftId)).toEqual([3]);
        await voidDocument('/credit-notes', draftId);
        expect(await movements('CreditNote', draftId)).toEqual([]);

        const openId = await create(
          '/credit-notes',
          creditNote(entries, { open: true }),
        );
        expect(await movements('CreditNote', openId)).toEqual([3]);
        expect(await onHand(itemId)).toEqual(3);
        await voidDocument('/credit-notes', openId);
        expect(await onHand(itemId)).toEqual(0);

        const unusedId = await create('/credit-notes', creditNote(entries));
        await send('delete', `/credit-notes/${unusedId}`).expect(200);
        expect(await onHand(itemId)).toEqual(0);
      },
    );
  });

  /** An open credit of 100 for each side, and how it gets used. */
  const credits = {
    'credit note': {
      path: '/credit-notes',
      type: 'CreditNote',
      refundType: 'RefundCreditNote',
      code: 'CREDIT_NOTE_CUSTOMER_CHANGE_NOT_ALLOWED',
      body: creditNote,
      changed: () => ({ customerId: otherCustomerId }),
      dated: (date: string) => ({ creditNoteDate: date }),
      account: () => ({ fromAccountId: 1000 }),
      refundPath: (id: number) => `/credit-notes/${id}/refunds`,
      apply: async (id: number) => {
        const invoiceId = await create('/sale-invoices', {
          customerId,
          invoiceDate: DAY,
          dueDate: DAY,
          invoiceNo: no(),
          delivered: true,
          entries: [line(100)],
          ...location,
        });
        await send('post', `/credit-notes/${id}/apply-invoices`, {
          entries: [{ invoiceId, amount: 10 }],
        }).expect(201);
      },
    },
    'vendor credit': {
      path: '/vendor-credits',
      type: 'VendorCredit',
      refundType: 'RefundVendorCredit',
      code: 'VENDOR_CREDIT_VENDOR_CHANGE_NOT_ALLOWED',
      body: vendorCredit,
      changed: () => ({ vendorId: otherVendorId }),
      dated: (date: string) => ({ vendorCreditDate: date }),
      account: () => ({ depositAccountId: 1000 }),
      refundPath: (id: number) => `/vendor-credits/${id}/refund`,
      apply: async (id: number) => {
        const billId = await create('/bills', {
          vendorId,
          billDate: DAY,
          dueDate: DAY,
          billNumber: no(),
          open: true,
          entries: [line(100)],
          ...location,
        });
        await send('post', `/vendor-credits/${id}/apply-to-bills`, {
          entries: [{ billId, amount: 10 }],
        }).expect(201);
      },
    },
  };

  /** The contacts on the ledger entries of a document. */
  const ledgerContacts = (type: string, id: number) =>
    withTenant(async (knex) => {
      const [rows] = await knex.raw(
        'SELECT DISTINCT CONTACT_ID AS C FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = ? AND REFERENCE_ID = ? AND CONTACT_ID IS NOT NULL',
        [type, id],
      );
      return rows.map((row: any) => Number(Object.values(row)[0]));
    });

  describe.each(Object.keys(credits) as (keyof typeof credits)[])(
    'used %s',
    (name) => {
      const credit = credits[name];
      const refund = (id: number, amount: number) =>
        send('post', credit.refundPath(id), {
          ...credit.account(),
          amount,
          date: DAY,
          exchangeRate: 1,
          referenceNo: no(),
          description: 'Used credit test',
        }).expect(201);
      const lastRefundId = () =>
        withTenant(async (knex) => {
          const [rows] = await knex.raw(
            'SELECT MAX(REFERENCE_ID) AS ID FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = ?',
            [credit.refundType],
          );
          return Number(Object.values(rows[0])[0]);
        });
      const open = () =>
        create(credit.path, credit.body([line(100)], { open: true }));

      it.each(['applied', 'refunded'])(
        'keeps its contact once %s',
        async (use) => {
          const id = await open();
          const edit = (extra: Record<string, any>) =>
            send(
              'put',
              `${credit.path}/${id}`,
              credit.body([line(100)], extra),
            );

          // Unused: the contact can change, and back.
          // The ledger entries follow it.
          const [other] = Object.values(credit.changed());
          const [contact] = await ledgerContacts(credit.type, id);
          expect(contact).not.toEqual(other);
          await edit(credit.changed()).expect(200);
          expect(await ledgerContacts(credit.type, id)).toEqual([other]);
          await edit({}).expect(200);
          expect(await ledgerContacts(credit.type, id)).toEqual([contact]);

          if (use === 'applied') await credit.apply(id);
          else await refund(id, 10);

          const res = await edit(credit.changed()).expect(400);
          expect(JSON.stringify(res.body)).toContain(credit.code);
          // The same contact still saves.
          await edit({}).expect(200);
        },
      );

      it('rewrites the cash basis entries of its refunds when edited', async () => {
        const id = await open();
        await refund(id, 40);
        const refundId = await lastRefundId();
        const legs = async (basis: 'cash' | 'accrual') =>
          (await fetchLegs(credit.refundType, refundId, basis)).map((leg) => ({
            accountId: leg.accountId,
            debit: leg.debit.amount,
            credit: leg.credit.amount,
          }));
        const accrual = await legs('accrual');
        const before = await legs('cash');
        expect(before).toHaveLength(2);

        // Half of it is now on another account, so half of the refund is too.
        await send(
          'put',
          `${credit.path}/${id}`,
          credit.body([
            line(100),
            { ...line(100, otherAccountItemId), index: 2 },
          ]),
        ).expect(200);

        const amounts = (await legs('cash')).map(
          (leg) => leg.debit - leg.credit,
        );
        const sign = name === 'credit note' ? 1 : -1;
        expect(amounts.map((a) => a * sign).sort((a, b) => a - b)).toEqual([
          -40, 20, 20,
        ]);
        expect(await legs('accrual')).toEqual(accrual);
      });

      it('refuses an edit that would rewrite a refund in a closed period', async () => {
        const id = await create(
          credit.path,
          credit.body([line(100)], { open: true, ...credit.dated(LATER) }),
        );
        await refund(id, 40);
        const refundId = await lastRefundId();
        const entryIds = () =>
          withTenant(async (knex) => {
            const [rows] = await knex.raw(
              'SELECT ID FROM ACCOUNTS_TRANSACTIONS WHERE REFERENCE_TYPE = ? AND REFERENCE_ID = ? ORDER BY ID',
              [credit.refundType, refundId],
            );
            return rows.map((row: any) => Number(Object.values(row)[0]));
          });
        const before = await entryIds();
        const edit = () =>
          send(
            'put',
            `${credit.path}/${id}`,
            credit.body([line(100, otherAccountItemId)], credit.dated(LATER)),
          );

        // Only the refund is in the closed period, not the credit.
        await send('put', '/closing-date', {
          closingDate: DAY,
          mode: 'warn',
        }).expect(200);
        try {
          const res = await edit().expect(400);
          expect(JSON.stringify(res.body)).toContain('CLOSING_DATE_WARNING');
          expect(await entryIds()).toEqual(before);

          // Confirmed, as for any other change in a closed period.
          await edit().set('x-closing-date-acknowledge', 'true').expect(200);
          expect(await entryIds()).not.toEqual(before);
        } finally {
          await send('delete', '/closing-date').expect(200);
        }
      });
    },
  );
});
