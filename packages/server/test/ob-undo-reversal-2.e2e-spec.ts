import { faker } from '@faker-js/faker';
import {
  api,
  cancelLock,
  createCustomer,
  createVendor,
  trialBalance,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks C1u (PR 2): cancel invoice write-off and remove an allocated landed cost reverse the
 * ledger instead of deleting it. See docs/evenbooks/design/c1-undo-as-reversal.md.
 */
const body = (res: any) => res.body?.data ?? res.body;
const cents = (v: unknown) =>
  Math.round(Number((v as any)?.amount ?? v ?? 0) * 100);

const legs = async (referenceType: string, referenceId: number) => {
  const res = await api().get(
    `/reports/transactions-by-reference?referenceType=${referenceType}&referenceId=${referenceId}`,
  );
  expect(res.status).toBe(200);
  return (res.body.transactions || []).map((r: any) => ({
    accountId: Number(r.account_id),
    debit: cents(r.debit),
    credit: cents(r.credit),
    date: String(r.date?.date ?? r.date).slice(0, 10),
  }));
};

/** Net (debit - credit) per account; empty when every account nets to zero. */
const nets = (
  rows: Array<{ accountId: number; debit: number; credit: number }>,
) => {
  const m = new Map<number, number>();
  rows.forEach((r) =>
    m.set(r.accountId, (m.get(r.accountId) ?? 0) + r.debit - r.credit),
  );
  return [...m.entries()].filter(([, v]) => v !== 0);
};

/** Every row of `before` is still present in `after`. */
const kept = (before: any[], after: any[]) => {
  const left = after.map((r) => JSON.stringify(r));
  return before.every((r) => {
    const i = left.indexOf(JSON.stringify(r));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
};

const balanced = async () => {
  const tb = await trialBalance();
  expect(Math.round(tb.debit * 100)).toBe(Math.round(tb.credit * 100));
};

const due = async (invoiceId: number) =>
  Number(body(await api().get(`/sale-invoices/${invoiceId}`)).due_amount);

const withClosingDate = async (
  closingDate: string,
  fn: () => Promise<void>,
) => {
  const before = await api().get('/closing-date');
  const prior = before.body.data ?? {};
  const set = await api().put('/closing-date', { closingDate, mode: 'warn' });
  expect(set.status).toBe(200);
  try {
    await fn();
  } finally {
    if (prior.closing_date) {
      await api().put('/closing-date', {
        closingDate: prior.closing_date,
        mode: prior.mode,
      });
    } else {
      await api().delete('/closing-date');
    }
  }
};

describe('Evenbooks C1u undo as reversal, part 2 (e2e)', () => {
  let customerId: number;
  let vendorId: number;

  beforeAll(async () => {
    await cancelLock();
    customerId = await createCustomer('C1U2 Customer');
    vendorId = await createVendor('C1U2 Vendor');
  });

  describe('cancel write-off', () => {
    const invoice = async (date: string) => {
      const res = await api().post('/sale-invoices', {
        customerId,
        invoiceDate: date,
        dueDate: date,
        invoiceNo: `C1U2-${uniq()}`,
        delivered: true,
        entries: [
          { index: 1, itemId: await serviceItem(), quantity: 1, rate: 300 },
        ],
      });
      expect(res.status).toBe(201);
      return Number(res.body.id);
    };
    const writeoff = (id: number, date: string) =>
      api().post(`/sale-invoices/${id}/writeoff`, {
        expenseAccountId: 1024,
        date,
        reason: 'C1u-2',
      });
    const cancel = (id: number) =>
      api().post(`/sale-invoices/${id}/cancel-writeoff`, {});

    it('keeps the write-off rows, adds a same-date reversal and re-opens the invoice', async () => {
      const id = await invoice('2023-03-01');
      const open = await due(id);
      expect((await writeoff(id, '2023-03-15')).status).toBe(200);
      const first = await legs('InvoiceWriteOff', id);
      expect(first).toHaveLength(2);

      expect((await cancel(id)).status).toBe(200);
      const after = await legs('InvoiceWriteOff', id);
      expect(after).toHaveLength(4);
      expect(kept(first, after)).toBe(true);
      expect(nets(after)).toEqual([]);
      expect(after.every((r) => r.date === '2023-03-15')).toBe(true);
      expect(await due(id)).toBe(open);
      const inv = body(await api().get(`/sale-invoices/${id}`));
      expect(Number(inv.writtenoff_amount ?? 0)).toBe(0);
      expect(inv.writtenoff_at ?? null).toBeNull();
      await balanced();
    });

    it('reverses only the open pair on a repeated write-off cycle', async () => {
      const id = await invoice('2023-04-01');
      const open = await due(id);
      await writeoff(id, '2023-04-10').expect(200);
      await cancel(id).expect(200);
      const once = await legs('InvoiceWriteOff', id);
      await writeoff(id, '2023-04-20').expect(200);
      await cancel(id).expect(200);
      const twice = await legs('InvoiceWriteOff', id);
      expect(twice).toHaveLength(8);
      expect(kept(once, twice)).toBe(true);
      expect(nets(twice)).toEqual([]);
      expect(twice.filter((r) => r.date === '2023-04-20')).toHaveLength(4);
      expect(await due(id)).toBe(open);
      await balanced();
    });

    it('refuses to cancel a write-off dated in a closed period unless acknowledged', async () => {
      const id = await invoice('2002-02-01');
      await writeoff(id, '2002-02-10').expect(200);
      await withClosingDate('2002-02-28', async () => {
        const refused = await cancel(id);
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('CLOSING_DATE_WARNING');
        expect(await legs('InvoiceWriteOff', id)).toHaveLength(2);

        const ok = await api()
          .post(`/sale-invoices/${id}/cancel-writeoff`, {})
          .set('x-closing-date-acknowledge', 'true');
        expect(ok.status).toBe(200);
        expect(nets(await legs('InvoiceWriteOff', id))).toEqual([]);
      });
    });
  });

  describe('remove landed cost', () => {
    let itemId: number;
    // Kept on its own inventory account, so moving its cost onto the other item
    // changes the balance of account 1007.
    let freightItemId: number;

    const bill = async (date: string, landedCost = false) => {
      const res = await api().post('/bills', {
        vendorId,
        billDate: date,
        dueDate: date,
        billNumber: faker.string.alphanumeric(10),
        open: true,
        branchId: 1,
        warehouseId: 1,
        entries: [
          {
            index: 1,
            itemId: landedCost ? freightItemId : itemId,
            quantity: 2,
            rate: 100,
            ...(landedCost ? { landedCost: true } : {}),
          },
        ],
      });
      expect(res.status).toBe(201);
      const id = Number(res.body.id);
      const entryId = body(await api().get(`/bills/${id}`)).entries[0].id;
      return { id, entryId };
    };

    const allocate = async (date: string, cost = 40) => {
      const source = await bill(date, true);
      const target = await bill(date);
      // Read after both bills post their own inventory debit.
      const inventoryBefore = cents(
        body(await api().get('/accounts/1007')).amount,
      );
      const res = await api().post(`/landed-cost/bills/${target.id}/allocate`, {
        transactionId: source.id,
        transactionType: 'Bill',
        transactionEntryId: source.entryId,
        allocationMethod: 'value',
        description: 'C1u-2 freight',
        items: [{ entryId: target.entryId, cost }],
      });
      expect(res.status).toBe(201);
      return {
        source,
        target,
        landedCostId: Number(res.body.id),
        inventoryBefore,
      };
    };

    beforeAll(async () => {
      await api()
        .put('/settings', {
          options: [{ group: 'features', key: 'landed_cost', value: 1 }],
        })
        .expect(200);
      const res = await api().post('/items', {
        name: `C1U2 Crate ${uniq()}`,
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sellAccountId: 1026,
        costAccountId: 1019,
        inventoryAccountId: 1007,
        costPrice: 100,
        sellPrice: 150,
      });
      expect(res.status).toBe(201);
      itemId = Number(res.body.id);

      const account = await api().post('/accounts', {
        name: `C1U2 Stock ${uniq()}`,
        code: faker.string.alphanumeric(6),
        accountType: 'inventory',
      });
      expect(account.status).toBe(201);
      const freight = await api().post('/items', {
        name: `C1U2 Freight ${uniq()}`,
        type: 'inventory',
        sellable: true,
        purchasable: true,
        sellAccountId: 1026,
        costAccountId: 1019,
        inventoryAccountId: Number(account.body.id),
        costPrice: 100,
        sellPrice: 150,
      });
      expect(freight.status).toBe(201);
      freightItemId = Number(freight.body.id);
    });

    it('keeps the LandedCost rows plus a reversal and returns the allocation', async () => {
      const { source, target, landedCostId, inventoryBefore } =
        await allocate('2023-05-01');
      const before = await legs('LandedCost', landedCostId);
      expect(before).toHaveLength(2);
      expect(cents(body(await api().get('/accounts/1007')).amount)).toBe(
        inventoryBefore + 4000,
      );

      const res = await api().delete(`/landed-cost/${landedCostId}`);
      expect(res.status).toBe(200);

      const after = await legs('LandedCost', landedCostId);
      expect(after).toHaveLength(4);
      expect(kept(before, after)).toBe(true);
      expect(nets(after)).toEqual([]);
      expect(after.every((r) => r.date === '2023-05-01')).toBe(true);
      expect(cents(body(await api().get('/accounts/1007')).amount)).toBe(
        inventoryBefore,
      );
      const list = await api().get(
        `/landed-cost/bills/${target.id}/transactions`,
      );
      expect(list.body.data).toEqual([]);
      const src = body(await api().get(`/bills/${source.id}`));
      expect(Number(src.allocated_cost_amount)).toBe(0);
      await balanced();

      // The bill can be voided again once the allocation is removed.
      await api().post(`/bills/${target.id}/void`, {}).expect(200);
    });

    it('refuses a removal dated in a closed period unless acknowledged', async () => {
      const { source, target, landedCostId } = await allocate('2002-03-01', 20);
      await withClosingDate('2002-03-31', async () => {
        const refused = await api().delete(`/landed-cost/${landedCostId}`);
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain('CLOSING_DATE_WARNING');
        expect(await legs('LandedCost', landedCostId)).toHaveLength(2);
        // The refusal rolls back the whole removal: the allocation stays.
        const stillAllocated = await api().get(
          `/landed-cost/bills/${target.id}/transactions`,
        );
        expect(stillAllocated.body.data).toHaveLength(1);
        expect(Number(stillAllocated.body.data[0].id)).toBe(landedCostId);
        const src = body(await api().get(`/bills/${source.id}`));
        expect(Number(src.allocated_cost_amount)).toBe(20);

        const ok = await api()
          .delete(`/landed-cost/${landedCostId}`)
          .set('x-closing-date-acknowledge', 'true');
        expect(ok.status).toBe(200);
        const rows = await legs('LandedCost', landedCostId);
        expect(rows).toHaveLength(4);
        expect(nets(rows)).toEqual([]);
      });
    });
  });
});

let serviceItemId: number | undefined;
async function serviceItem() {
  if (serviceItemId) return serviceItemId;
  const res = await api().post('/items', {
    name: `C1U2 Service ${uniq()}`,
    type: 'service',
    sellable: true,
    purchasable: true,
    sellAccountId: 1026,
    costAccountId: 1019,
    sellPrice: 300,
  });
  serviceItemId = Number(res.body.id);
  return serviceItemId;
}
