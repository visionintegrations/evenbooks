import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createVendor,
  expectBalanced,
  expectLegs,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';
import {
  AccountsByCode,
  collectAccountNodes,
  fetchAccountsByCode,
  fetchBalanceSheet,
  findNodeTotal,
} from './_utils/balance-sheet';

const AR = '10007';
const AP = '20001';
const LOAN = '20003';
const EQUIPMENT = '10005';
const TAX_PAYABLE = '20006';
const INCOME = '50002';
const EXPENSE = '40002';

/**
 * Evenbooks: expense, bill and invoice lines on loan, asset and tax accounts.
 *
 * The report fixtures use their own far-future dates, and the assertions compare
 * with a baseline, so other specs on the shared tenant don't disturb them.
 */
describe('Lines on loan, asset and tax accounts (e2e)', () => {
  let accounts: AccountsByCode;
  let customerId: number;
  let vendorId: number;

  const id = (code: string) => accounts[code].id;

  const post = (path: string, body: object) =>
    request(app.getHttpServer()).post(path).set(authHeaders()).send(body);

  const errorTypes = (res: request.Response) =>
    (res.body.errors ?? []).map((error: { type: string }) => error.type);

  const postExpense = (lines: [string, number][], paymentAccountId = 1000) =>
    post('/expenses', {
      exchangeRate: 1,
      paymentAccountId,
      referenceNo: faker.string.alphanumeric(10),
      publish: true,
      paymentDate: '2023-03-01',
      branchId: 1,
      categories: lines.map(([code, amount], index) => ({
        index: index + 1,
        expenseAccountId: id(code),
        amount,
        description: `Line ${index + 1}`,
      })),
    });

  const postInvoice = (lines: [string, number][], invoiceDate = '2023-03-01') =>
    post('/sale-invoices', {
      customerId,
      invoiceDate,
      dueDate: invoiceDate,
      invoiceNo: faker.string.uuid(),
      delivered: true,
      branchId: 1,
      warehouseId: 1,
      entries: lines.map(([code, rate], index) => ({
        index: index + 1,
        sellAccountId: id(code),
        quantity: 1,
        rate,
        description: `Line ${index + 1}`,
      })),
    });

  const postBill = (lines: [string, number][], billDate = '2023-03-01') =>
    post('/bills', {
      vendorId,
      billDate,
      dueDate: billDate,
      billNumber: faker.string.alphanumeric(10),
      open: true,
      branchId: 1,
      warehouseId: 1,
      entries: lines.map(([code, rate], index) => ({
        index: index + 1,
        costAccountId: id(code),
        quantity: 1,
        rate,
        description: `Line ${index + 1}`,
      })),
    });

  beforeAll(async () => {
    await cancelTransactionsLock();

    const currency = await getBaseCurrency();
    customerId = await createCustomer(currency);
    vendorId = await createVendor(currency);
    accounts = await fetchAccountsByCode();
  });

  describe('Expense', () => {
    it('pays down a loan', async () => {
      const res = await postExpense([
        [LOAN, 450],
        [EXPENSE, 50],
      ]).expect(201);
      const legs = await fetchLegs('Expense', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: '10001', credit: 500 },
        { accountCode: LOAN, debit: 450 },
        { accountCode: EXPENSE, debit: 50 },
      ]);
    });

    it('credits the negative lines of a payroll-style check', async () => {
      const res = await postExpense([
        [EXPENSE, 1000],
        [LOAN, -150.25],
        [TAX_PAYABLE, -100],
      ]).expect(201);
      const legs = await fetchLegs('Expense', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: '10001', credit: 749.75 },
        { accountCode: EXPENSE, debit: 1000 },
        { accountCode: LOAN, credit: 150.25, debit: 0 },
        { accountCode: TAX_PAYABLE, credit: 100, debit: 0 },
      ]);
    });

    it.each([
      ['zero', -100],
      ['negative', -150],
    ])('refuses a %s total', async (_label, amount) => {
      const res = await postExpense([
        [EXPENSE, 100],
        [LOAN, amount],
      ]).expect(400);

      expect(errorTypes(res)).toContain('total_amount_equals_zero');
    });

    it.each([
      ['receivable', AR],
      ['payable', AP],
    ])('refuses a line on the %s account', async (_label, code) => {
      const res = await postExpense([[code, 100]]).expect(400);

      expect(errorTypes(res)).toContain('expenses_account_has_invalid_type');
    });
  });

  describe('Invoice and bill', () => {
    it('posts invoice lines to a tax and an asset account', async () => {
      const res = await postInvoice([
        [INCOME, 600],
        [TAX_PAYABLE, 100],
        [EQUIPMENT, 300],
      ]).expect(201);
      const legs = await fetchLegs('SaleInvoice', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: AR, debit: 1000 },
        { accountCode: INCOME, credit: 600 },
        { accountCode: TAX_PAYABLE, credit: 100 },
        { accountCode: EQUIPMENT, credit: 300 },
      ]);
    });

    it('posts bill lines to a loan and an asset account', async () => {
      const res = await postBill([
        [EQUIPMENT, 800],
        [LOAN, 200],
      ]).expect(201);
      const legs = await fetchLegs('Bill', res.body.id);

      expectBalanced(legs);
      expectLegs(legs, [
        { accountCode: AP, credit: 1000 },
        { accountCode: EQUIPMENT, debit: 800 },
        { accountCode: LOAN, debit: 200 },
      ]);
    });

    it.each([
      ['receivable', AR],
      ['payable', AP],
    ])('refuses lines on the %s account', async (_label, code) => {
      const invoice = await postInvoice([[code, 100]]).expect(400);
      const bill = await postBill([[code, 100]]).expect(400);

      expect(errorTypes(invoice)).toContain('ENTRIES_ACCOUNT_TYPE_INVALID');
      expect(errorTypes(bill)).toContain('ENTRIES_ACCOUNT_TYPE_INVALID');
    });
  });

  describe('Reports of a part-paid invoice', () => {
    const range = { fromDate: '2036-04-01', toDate: '2036-04-30' };
    type Basis = 'cash' | 'accrual';

    const accountTotal = (nodes: any[], code: string) =>
      Number(
        collectAccountNodes(nodes).find((n) => Number(n.id) === id(code))?.total
          ?.amount ?? 0,
      );

    /** The balances the fixtures move, after checking the sheet balances. */
    const snapshot = async (basis: Basis) => {
      const sheet = (await fetchBalanceSheet({ ...range, basis } as any)).data;
      const profitLoss = await request(app.getHttpServer())
        .get('/reports/profit-loss-sheet')
        .query({ ...range, basis })
        .set(authHeaders())
        .expect(200);

      return {
        gap:
          findNodeTotal(sheet, 'ASSETS') -
          findNodeTotal(sheet, 'LIABILITY_EQUITY'),
        bank: accountTotal(sheet, '10001'),
        receivable: accountTotal(sheet, AR),
        equipment: accountTotal(sheet, EQUIPMENT),
        tax: accountTotal(sheet, TAX_PAYABLE),
        income: accountTotal(profitLoss.body.data, INCOME),
        taxOnProfitLoss: accountTotal(profitLoss.body.data, TAX_PAYABLE),
        netIncome: findNodeTotal(profitLoss.body.data, 'NET_INCOME'),
      };
    };

    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    let before: Record<Basis, Snapshot>;
    let after: Record<Basis, Snapshot>;

    beforeAll(async () => {
      before = {
        cash: await snapshot('cash'),
        accrual: await snapshot('accrual'),
      };
      const invoice = await postInvoice(
        [
          [INCOME, 600],
          [TAX_PAYABLE, 100],
          [EQUIPMENT, 300],
        ],
        '2036-04-10',
      ).expect(201);

      // Half of the invoice is paid.
      await post('/payments-received', {
        customerId,
        paymentDate: '2036-04-12',
        exchangeRate: 1,
        referenceNo: faker.string.uuid(),
        depositAccountId: 1000,
        paymentReceiveNo: faker.string.uuid(),
        entries: [{ index: 1, invoiceId: invoice.body.id, paymentAmount: 500 }],
        branchId: 1,
      }).expect(201);

      after = {
        cash: await snapshot('cash'),
        accrual: await snapshot('accrual'),
      };
    });

    const expectMoves = (basis: Basis, moves: Partial<Snapshot>) =>
      Object.entries(moves).forEach(([key, amount]) => {
        const moved = after[basis][key] - before[basis][key];
        expect(`${key} ${moved.toFixed(2)}`).toBe(
          `${key} ${amount.toFixed(2)}`,
        );
      });

    it('counts the paid half on the cash basis', () => {
      expectMoves('cash', {
        gap: 0,
        bank: 500,
        receivable: 0,
        equipment: -150,
        tax: 50,
        income: 300,
        taxOnProfitLoss: 0,
        netIncome: 300,
      });
      expect(after.cash.gap).toBeCloseTo(0, 2);
    });

    it('counts the whole invoice on the accrual basis', () => {
      expectMoves('accrual', {
        gap: 0,
        bank: 500,
        receivable: 500,
        equipment: -300,
        tax: 100,
        income: 600,
        taxOnProfitLoss: 0,
        netIncome: 600,
      });
      expect(after.accrual.gap).toBeCloseTo(0, 2);
    });
  });
});
