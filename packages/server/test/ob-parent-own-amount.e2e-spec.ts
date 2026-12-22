import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

const api = (method: 'get' | 'post', url: string) =>
  request(app.getHttpServer())
    [method](url)
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);

const suffix = faker.string.alphanumeric(6);
const names = {
  expense: `Travel ${suffix}`,
  subExpense: `Airfare ${suffix}`,
  bank: `Operating ${suffix}`,
  subBank: `Petty ${suffix}`,
};
const period = { fromDate: '2031-01-01', toDate: '2031-12-31' };

const createAccount = async (
  name: string,
  accountType: string,
  parentAccountId?: number,
): Promise<number> => {
  const response = await api('post', '/accounts')
    .send({ name, accountType, parentAccountId })
    .expect(201);
  return response.body.id;
};

/** [name, total] of every row, depth first. */
const flatten = (rows: any[]): [string, string][] =>
  rows.flatMap((row) => [
    [row.cells[0].value, row.cells[1].value],
    ...flatten(row.children ?? []),
  ]);

const tableRows = async (url: string) => {
  const response = await api('get', url)
    .query(period)
    .set('accept', 'application/json+table')
    .expect(200);
  return flatten(response.body.table.rows);
};

describe('Statements: a parent account’s own amount (e2e)', () => {
  beforeAll(async () => {
    const expense = await createAccount(names.expense, 'expense');
    const subExpense = await createAccount(
      names.subExpense,
      'expense',
      expense,
    );
    const bank = await createAccount(names.bank, 'bank');
    const subBank = await createAccount(names.subBank, 'bank', bank);
    const line = (accountId: number, debit: number, credit: number) => ({
      accountId,
      debit,
      credit,
    });
    await api('post', '/manual-journals')
      .send({
        date: '2031-06-01',
        journalNumber: faker.string.uuid(),
        publish: true,
        entries: [
          line(expense, 100, 0),
          line(subExpense, 50, 0),
          line(bank, 0, 180),
          line(subBank, 30, 0),
        ].map((entry, i) => ({ ...entry, index: i + 1 })),
      })
      .expect(201);
  });

  const expected = (parent: string, child: string, amounts: string[]) => [
    [parent, amounts[0]],
    [child, amounts[1]],
    [`Total ${parent}`, amounts[2]],
  ];
  const linesOf = (rows: [string, string][], parent: string) => {
    const start = rows.findIndex(([name]) => name === parent);
    return rows.slice(start, start + 3);
  };

  it('has its own line on the Profit and Loss', async () => {
    const rows = await tableRows('/reports/profit-loss-sheet');

    expect(linesOf(rows, names.expense)).toEqual(
      expected(names.expense, names.subExpense, ['100.00', '50.00', '150.00']),
    );
  });

  it('has its own line on the Balance Sheet', async () => {
    const rows = await tableRows('/reports/balance-sheet');

    expect(linesOf(rows, names.bank)).toEqual(
      expected(names.bank, names.subBank, ['-180.00', '30.00', '-150.00']),
    );
  });

  it.each([
    ['/reports/profit-loss-sheet', 'expense', '100.00', '150.00'],
    ['/reports/balance-sheet', 'bank', '-180.00', '-150.00'],
  ])('is in the CSV of %s', async (url, parent, own, total) => {
    const response = await api('get', url)
      .query(period)
      .set('accept', 'application/csv')
      .expect(200);
    const name = names[parent as keyof typeof names];

    expect(response.text).toContain(`${name},${own}`);
    expect(response.text).toContain(`Total ${name},${total}`);
  });
});
