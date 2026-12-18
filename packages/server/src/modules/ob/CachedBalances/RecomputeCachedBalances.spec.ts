import knexFactory from 'knex';
import { knexSnakeCaseMappers } from 'objection';
import * as recompute from '@/database/tenant/migrations/20261231120200_ob_recompute_cached_balances';

/**
 * Evenbooks: 20261231120200 rebuilds accounts.amount and contacts.balance from
 * the ledger. Queries are built by a real knex with the engine's identifier
 * mapper; only their execution is faked, so unmapped names fail here too.
 */
type Row = Record<string, any>;
type Db = Record<'ACCOUNTS' | 'CONTACTS' | 'ACCOUNTS_TRANSACTIONS', Row[]>;

const mappers = knexSnakeCaseMappers({ upperCase: true });

const fakeKnex = (db: Db) => {
  const writes: string[] = [];
  const statements: string[] = [];
  const knex = knexFactory({ client: 'mysql2', ...mappers });
  const client: any = knex.client;
  client.acquireConnection = async () => ({});
  client.releaseConnection = async () => undefined;
  client._query = async (_connection: unknown, obj: any) => {
    const { sql, bindings } = obj;
    statements.push(sql);
    const update = /^update `(\w+)` set `(\w+)` = \? where `ID` = \?$/.exec(
      sql,
    );
    if (update) {
      const row = db[update[1]].find((r: Row) => r.ID === bindings[1]);
      row[update[2]] = bindings[0];
      writes.push(`${update[1]} ${bindings[1]} ${bindings[0]}`);
      obj.response = [{ affectedRows: 1 }, undefined];
      return obj;
    }
    const select = /^select (.+) from `(\w+)`/.exec(sql);
    if (!select) throw new Error(`unexpected SQL: ${sql}`);
    const columns = [...select[1].matchAll(/`(\w+)`/g)].map((m) => m[1]);
    let rows = db[select[2]];
    if (select[2] === 'ACCOUNTS_TRANSACTIONS') {
      expect(sql).toMatch(/where `ID` > \? order by `ID` asc limit \?$/);
      rows = rows.filter((r) => r.ID > bindings[0]).slice(0, bindings[1]);
    } else {
      expect(sql).toMatch(/ for update$/);
    }
    obj.response = [
      rows.map((r) =>
        Object.fromEntries(
          columns.map((c) => {
            if (!(c in r)) throw new Error(`no column ${c}`);
            return [c, r[c]];
          }),
        ),
      ),
      [],
    ];
    return obj;
  };
  return { knex, writes, statements };
};

const account = (
  ID: number,
  ACCOUNT_TYPE: string,
  AMOUNT: string | null,
  CURRENCY_CODE: string | null = 'USD',
  SEEDED_AT: string | null = '2026-01-01',
): Row => ({ ID, ACCOUNT_TYPE, AMOUNT, CURRENCY_CODE, SEEDED_AT });

const contact = (ID: number, BALANCE: string, CURRENCY_CODE = 'USD'): Row => ({
  ID,
  BALANCE,
  CURRENCY_CODE,
});

let nextId = 1000;
const entry = (
  REFERENCE: string,
  ACCOUNT_ID: number,
  DEBIT: string | null,
  CREDIT: string | null,
  more: Row = {},
): Row => ({
  ID: nextId++,
  ACCOUNT_ID,
  CONTACT_ID: null,
  DEBIT,
  CREDIT,
  CURRENCY_CODE: 'USD',
  EXCHANGE_RATE: '1.000000000',
  REFERENCE_TYPE: REFERENCE.split(':')[0],
  REFERENCE_ID: Number(REFERENCE.split(':')[1]),
  BASIS: null,
  ...more,
});

const amounts = (rows: Row[], column: string) =>
  Object.fromEntries(rows.map((r) => [r.ID, r[column]]));

describe('20261231120200 recomputes the cached balances', () => {
  const homeDb = (): Db => ({
    ACCOUNTS: [
      account(1, 'accounts-receivable', '900.00000'),
      account(2, 'accounts-payable', '450.00000'),
      account(3, 'equity', '1350.00000'), // drifted by a bill line edit
      account(4, 'income', null),
      account(5, 'bank', null), // never used
    ],
    CONTACTS: [contact(7, '900.000'), contact(8, '450.000'), contact(9, '3')],
    ACCOUNTS_TRANSACTIONS: [
      entry('Bill:1', 2, null, '450.000', { CONTACT_ID: 8 }),
      entry('Bill:1', 3, '450.000', null, { CONTACT_ID: 8 }),
      entry('SaleInvoice:1', 1, '100.125', null, { CONTACT_ID: 7 }),
      entry('SaleInvoice:1', 4, null, '100.125', { BASIS: 'accrual' }),
      entry('SaleInvoice:1', 4, null, '60.000', { BASIS: 'cash' }),
    ],
  });

  it('signs by the normal side, skips cash rows and is a no-op when re-run', async () => {
    const db = homeDb();
    const first = fakeKnex(db);
    await recompute.up(first.knex);
    expect(amounts(db.ACCOUNTS, 'AMOUNT')).toEqual({
      1: '100.12500',
      2: '450.00000',
      3: '-450.00000',
      4: '100.12500',
      5: null,
    });
    expect(amounts(db.CONTACTS, 'BALANCE')).toEqual({
      7: '100.125',
      8: '450.000',
      9: '0.000',
    });
    expect(first.statements[0]).toMatch(/from `ACCOUNTS` for update/);
    expect(first.statements[1]).toMatch(/from `CONTACTS` for update/);

    const second = fakeKnex(db);
    await recompute.up(second.knex);
    expect(second.writes).toEqual([]);
  });

  it('keeps foreign balances in their currency, rounded per reference', async () => {
    const eur = { CURRENCY_CODE: 'EUR', EXCHANGE_RATE: '1.370000000' };
    const db: Db = {
      ACCOUNTS: [
        account(1, 'income', '0.00000'),
        account(2, 'accounts-receivable', '0.00000', 'EUR', null),
      ],
      CONTACTS: [contact(7, '0.000', 'EUR')],
      ACCOUNTS_TRANSACTIONS: [
        // 10.00 / 1.37 = 7.299270..: 7.29927 and 7.299 per reference.
        ...[1, 2, 3].map((n) =>
          entry(`SaleInvoice:${n}`, 2, '10.000', null, {
            ...eur,
            CONTACT_ID: 7,
          }),
        ),
        // A revaluation posts in home currency only.
        entry('FxRevaluation:1', 2, '5.000', null, { CONTACT_ID: 7 }),
      ],
    };
    await recompute.up(fakeKnex(db).knex);
    expect(db.ACCOUNTS[1].AMOUNT).toBe('21.89781');
    expect(db.CONTACTS[0].BALANCE).toBe('21.897');
  });

  it('reads the ledger past one batch', async () => {
    const db: Db = {
      ACCOUNTS: [account(1, 'bank', '0.00000')],
      CONTACTS: [],
      ACCOUNTS_TRANSACTIONS: Array.from({ length: 5001 }, (_, i) =>
        entry(`CashflowTransaction:${i}`, 1, '0.010', null),
      ),
    };
    await recompute.up(fakeKnex(db).knex);
    expect(db.ACCOUNTS[0].AMOUNT).toBe('50.01000');
  });

  it('with an unknown base currency, fixes what is certain and warns about the rest', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const db: Db = {
      ACCOUNTS: [
        account(1, 'bank', '1.00000', 'USD', null),
        account(2, 'bank', '1.00000', 'EUR', null),
      ],
      CONTACTS: [],
      ACCOUNTS_TRANSACTIONS: [
        entry('Expense:1', 1, '20.000', null),
        entry('Expense:2', 2, '20.000', null, {
          CURRENCY_CODE: 'EUR',
          EXCHANGE_RATE: '1.250000000',
        }),
      ],
    };
    await recompute.up(fakeKnex(db).knex);
    expect(amounts(db.ACCOUNTS, 'AMOUNT')).toEqual({
      1: '20.00000',
      2: '1.00000',
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('(ids: 2)'));
    warn.mockRestore();
  });

  it('does nothing for a company without accounts yet', async () => {
    const fake = fakeKnex({
      ACCOUNTS: [],
      CONTACTS: [],
      ACCOUNTS_TRANSACTIONS: [],
    });
    await recompute.up(fake.knex);
    expect(fake.statements).toHaveLength(1);
  });
});
