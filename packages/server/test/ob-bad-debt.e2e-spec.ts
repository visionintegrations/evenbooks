import {
  api,
  cancelLock,
  createServiceItem,
  errorType,
  today,
  trialBalance,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M8 P9b (G22): bad-debt write-off. Writing off an invoice posts one balanced entry
 * (debit the chosen expense account, credit A/R) for the open balance; cancelling keeps the rows
 * and adds a reversal; a date in a closed period, a draft or settled invoice, a date before the
 * invoice and a non-expense account are refused. See docs/evenbooks/design/m8-p9-small-items.md.
 */
const body = (res: any) => res.body?.data ?? res.body;
const cents = (v: unknown) =>
  Math.round(Number((v as any)?.amount ?? v ?? 0) * 100);

const legs = async (referenceId: number) => {
  const res = await api().get(
    `/reports/transactions-by-reference?referenceType=InvoiceWriteOff&referenceId=${referenceId}`,
  );
  expect(res.status).toBe(200);
  return (res.body.transactions || []).map((r: any) => ({
    accountId: Number(r.account_id),
    debit: cents(r.debit),
    credit: cents(r.credit),
    date: String(r.date?.date ?? r.date).slice(0, 10),
  }));
};

const nets = (
  rows: Array<{ accountId: number; debit: number; credit: number }>,
) => {
  const m = new Map<number, number>();
  rows.forEach((r) =>
    m.set(r.accountId, (m.get(r.accountId) ?? 0) + r.debit - r.credit),
  );
  return [...m.entries()].filter(([, v]) => v !== 0);
};

const balanced = async () => {
  const tb = await trialBalance();
  expect(Math.round(tb.debit * 100)).toBe(Math.round(tb.credit * 100));
};

const getInvoice = async (id: number) =>
  body(await api().get(`/sale-invoices/${id}`));

const withClosingDate = async (
  closingDate: string,
  fn: () => Promise<void>,
) => {
  const prior = (await api().get('/closing-date')).body.data ?? {};
  expect(
    (await api().put('/closing-date', { closingDate, mode: 'warn' })).status,
  ).toBe(200);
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

describe('Evenbooks M8 P9b bad-debt write-off (e2e)', () => {
  let customerId: number;
  let customerName: string;
  let itemId: number;
  let badDebtId: number;
  let bankId: number;

  const account = async (name: string, accountType: string) => {
    const res = await api().post('/accounts', {
      name: `${name} ${uniq()}`,
      accountType,
    });
    expect([200, 201]).toContain(res.status);
    return Number(body(res).id);
  };

  const invoice = async (date: string, rate = 120, delivered = true) => {
    const res = await api().post('/sale-invoices', {
      customerId,
      invoiceDate: date,
      dueDate: date,
      invoiceNo: `G22-${uniq()}`,
      delivered,
      entries: [{ index: 1, itemId, quantity: 1, rate }],
    });
    expect(res.status).toBe(201);
    return Number(res.body.id);
  };

  const pay = async (invoiceId: number, amount: number, date: string) => {
    const res = await api().post('/payments-received', {
      customerId,
      paymentDate: date,
      exchangeRate: 1,
      depositAccountId: bankId,
      paymentReceiveNo: `G22P-${uniq()}`,
      entries: [{ index: 1, invoiceId, paymentAmount: amount }],
    });
    expect(res.status).toBe(201);
  };

  const writeoff = (id: number, extra: Record<string, unknown> = {}) =>
    api().post(`/sale-invoices/${id}/writeoff`, {
      expenseAccountId: badDebtId,
      ...extra,
    });

  beforeAll(async () => {
    await cancelLock();
    customerName = `G22 Customer ${uniq()}`;
    const c = await api().post('/customers', {
      displayName: customerName,
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = Number(c.body.id);
    itemId = await createServiceItem(120);
    badDebtId = await account('Bad debt', 'expense');
    bankId = await account('G22 Checking', 'bank');
  });

  it('posts one balanced entry for the open balance and clears the A/R', async () => {
    const id = await invoice('2024-05-01');
    const res = await writeoff(id, { date: '2024-06-30', reason: 'Closed' });
    expect(res.status).toBe(200);

    const rows = await legs(id);
    expect(rows).toHaveLength(2);
    const debit = rows.find((r) => r.debit > 0);
    const credit = rows.find((r) => r.credit > 0);
    expect(debit).toMatchObject({ accountId: badDebtId, debit: 12000 });
    expect(credit?.credit).toBe(12000);
    expect(rows.every((r) => r.date === '2024-06-30')).toBe(true);
    const ar = body(await api().get(`/accounts/${credit!.accountId}`));
    expect(ar.account_type ?? ar.accountType).toBe('accounts-receivable');

    const inv = await getInvoice(id);
    expect(Number(inv.due_amount)).toBe(0);
    expect(Number(inv.writtenoff_amount)).toBe(120);
    expect(inv.is_writtenoff).toBe(true);

    const aging = await api().get(
      `/reports/receivable-aging-summary?asDate=${today}`,
    );
    expect(aging.status).toBe(200);
    const row = (
      body(aging).customers ??
      aging.body.data?.customers ??
      []
    ).find((r: any) => r.customer_name === customerName);
    expect(cents(row?.total ?? 0)).toBe(0);
    await balanced();
  });

  it('writes off only what is left on a partly paid invoice, with no reason', async () => {
    const id = await invoice('2024-07-01');
    await pay(id, 50, '2024-07-05');
    const res = await writeoff(id, { date: '2024-07-31' });
    expect(res.status).toBe(200);
    const rows = await legs(id);
    expect(rows.map((r) => r.debit + r.credit)).toEqual([7000, 7000]);
    expect(nets(rows)).toHaveLength(2);
    expect(Number((await getInvoice(id)).due_amount)).toBe(0);
    await balanced();
  });

  it('cancelling keeps the rows, adds a reversal and re-opens the balance', async () => {
    const id = await invoice('2024-08-01');
    await writeoff(id, { date: '2024-08-15' }).expect(200);
    const cancel = await api().post(`/sale-invoices/${id}/cancel-writeoff`, {});
    expect(cancel.status).toBe(200);
    const rows = await legs(id);
    expect(rows).toHaveLength(4);
    expect(nets(rows)).toEqual([]);
    const inv = await getInvoice(id);
    expect(Number(inv.due_amount)).toBe(120);
    expect(inv.is_writtenoff).toBe(false);
    await balanced();
  });

  it('refuses to edit a written-off invoice until the write-off is cancelled', async () => {
    const id = await invoice('2024-10-01');
    await writeoff(id, { date: '2024-10-15' }).expect(200);
    const edit = (rate: number) =>
      api().put(`/sale-invoices/${id}`, {
        customerId,
        invoiceDate: '2024-10-01',
        dueDate: '2024-10-01',
        delivered: true,
        entries: [{ index: 1, itemId, quantity: 1, rate }],
      });

    const refused = await edit(200);
    expect(refused.status).toBe(400);
    expect(errorType(refused)).toBe('WRITEOFF_INVOICE_EDIT_REFUSED');
    const inv = await getInvoice(id);
    expect(Number(inv.amount)).toBe(120);
    expect(Number(inv.writtenoff_amount)).toBe(120);
    expect((await legs(id)).map((r) => r.debit + r.credit)).toEqual([
      12000, 12000,
    ]);

    // Once the write-off is cancelled the invoice can be edited again.
    await api().post(`/sale-invoices/${id}/cancel-writeoff`, {}).expect(200);
    expect((await edit(200)).status).toBe(200);
    expect(Number((await getInvoice(id)).due_amount)).toBe(200);
    await balanced();
  });

  it('refuses a write-off dated in a closed period', async () => {
    const id = await invoice('2003-01-10');
    await withClosingDate('2003-03-31', async () => {
      const refused = await writeoff(id, { date: '2003-02-15' });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('CLOSING_DATE_WARNING');
      expect(await legs(id)).toHaveLength(0);
      expect(Number((await getInvoice(id)).due_amount)).toBe(120);

      // A date after the closing date goes through.
      const ok = await writeoff(id, { date: '2003-04-01' });
      expect(ok.status).toBe(200);
    });
  });

  it('refuses a draft invoice, a settled invoice, an early date and a non-expense account', async () => {
    const draft = await invoice('2024-09-01', 120, false);
    expect(errorType(await writeoff(draft, { date: '2024-09-02' }))).toBe(
      'WRITEOFF_INVOICE_NOT_DELIVERED',
    );

    const paid = await invoice('2024-09-01');
    await pay(paid, 120, '2024-09-02');
    expect(errorType(await writeoff(paid, { date: '2024-09-03' }))).toBe(
      'WRITEOFF_NO_OPEN_BALANCE',
    );

    const open = await invoice('2024-09-10');
    expect(errorType(await writeoff(open, { date: '2024-09-09' }))).toBe(
      'WRITEOFF_DATE_BEFORE_INVOICE',
    );
    expect(
      errorType(
        await writeoff(open, { date: '2024-09-11', expenseAccountId: bankId }),
      ),
    ).toBe('WRITEOFF_ACCOUNT_NOT_EXPENSE');
    expect(
      errorType(
        await writeoff(open, { date: '2024-09-11', expenseAccountId: 999999 }),
      ),
    ).toBe('WRITEOFF_ACCOUNT_NOT_FOUND');
    for (const id of [draft, paid, open]) {
      expect(await legs(id)).toHaveLength(0);
    }
    await balanced();
  });
});
