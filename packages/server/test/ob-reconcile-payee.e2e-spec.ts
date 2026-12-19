import {
  api,
  cancelLock,
  createCustomer,
  createServiceItem,
  createVendor,
  today,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Reconciliation rows carry the payee (customer or vendor display name). The ledger's bank-side line has no
 * contact for most kinds, so the name comes from the source document. This runs real GL output, no hand-built rows.
 */
const body = (res: any) => res.body?.data ?? res.body;
const pick = (o: any, camel: string) =>
  o?.[camel] ?? o?.[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];

const bankAccount = async (name: string) => {
  const res = await api().post('/accounts', {
    name: `${name} ${uniq()}`,
    accountType: 'bank',
  });
  expect([200, 201]).toContain(res.status);
  return Number(body(res).id);
};

/** Starts a reconciliation for the account and returns its rows by referenceType. */
const reconcileRows = async (accountId: number, endingBalance: number) => {
  const rec = await api().post('/banking/reconciliations', {
    accountId,
    startDate: today,
    endDate: today,
    endingBalance,
  });
  expect([200, 201]).toContain(rec.status);
  const id = Number(body(rec).id);
  const detail = body(await api().get(`/banking/reconciliations/${id}`));
  const rows: any[] = detail.transactions ?? [];
  const byType = (type: string) =>
    rows.find((r) => pick(r, 'referenceType') === type);
  return { id, rows, byType };
};

describe('Reconciliation payee (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
  });

  it('names the customer on a payment received', async () => {
    const bankId = await bankAccount('Payee Bank In');
    const customerId = await createCustomer('Harbor Light Bakery');
    const itemId = await createServiceItem(90);
    const inv = await api().post('/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      invoiceNo: `PY-${uniq()}`,
      delivered: true,
      branchId: 1,
      warehouseId: 1,
      entries: [{ index: 1, itemId, quantity: 1, rate: 90 }],
    });
    expect(inv.status).toBe(201);
    const pay = await api().post('/payments-received', {
      customerId,
      paymentDate: today,
      exchangeRate: 1,
      depositAccountId: bankId,
      paymentReceiveNo: `PR-${uniq()}`,
      entries: [{ index: 1, invoiceId: inv.body.id, paymentAmount: 90 }],
      branchId: 1,
    });
    expect(pay.status).toBe(201);
    const customer = body(await api().get(`/customers/${customerId}`));

    const { byType } = await reconcileRows(bankId, 90);
    const row = byType('PaymentReceive');
    expect(row).toBeDefined();
    expect(pick(row, 'payeeName')).toBe(pick(customer, 'displayName'));
  });

  it('names the vendor on a bill payment', async () => {
    const bankId = await bankAccount('Payee Bank Bill');
    const vendorId = await createVendor('Granite Peak Paper');
    const itemId = await createServiceItem(null);
    const bill = await api().post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: `B-${uniq()}`.slice(0, 30),
      branchId: 1,
      warehouseId: 1,
      open: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 40 }],
    });
    expect(bill.status).toBe(201);
    const pay = await api().post('/bill-payments', {
      vendorId,
      paymentAccountId: bankId,
      paymentDate: today,
      paymentNumber: `BP-${uniq()}`.slice(0, 30),
      branchId: 1,
      entries: [{ billId: bill.body.id, paymentAmount: 40 }],
    });
    expect(pay.status).toBe(201);
    const vendor = body(await api().get(`/vendors/${vendorId}`));

    const { byType } = await reconcileRows(bankId, -40);
    const row = byType('BillPayment');
    expect(row).toBeDefined();
    expect(pick(row, 'payeeName')).toBe(pick(vendor, 'displayName'));
  });

  it('names the payee on an expense and returns null for a transfer', async () => {
    const bankId = await bankAccount('Payee Bank Exp');
    const savingsId = await bankAccount('Payee Savings');
    const vendorId = await createVendor('Pine Ridge Supply');
    const exp = await api().post('/expenses', {
      exchangeRate: 1,
      paymentAccountId: bankId,
      payeeId: vendorId,
      referenceNo: `E-${uniq()}`.slice(0, 30),
      publish: true,
      paymentDate: today,
      categories: [
        {
          index: 1,
          expenseAccountId: 1021,
          amount: 25,
          description: 'Supplies',
        },
      ],
    });
    expect(exp.status).toBe(201);
    const transfer = await api().post('/ob/transfers', {
      date: today,
      fromAccountId: bankId,
      toAccountId: savingsId,
      amount: 10,
      memo: 'Move to savings',
    });
    expect([200, 201]).toContain(transfer.status);
    const vendor = body(await api().get(`/vendors/${vendorId}`));

    const { byType } = await reconcileRows(bankId, -35);
    const expense = byType('Expense');
    expect(expense).toBeDefined();
    expect(pick(expense, 'payeeName')).toBe(pick(vendor, 'displayName'));
    const move = byType('CashflowTransaction');
    expect(move).toBeDefined();
    expect(pick(move, 'payeeName') ?? null).toBeNull();
  });
});
