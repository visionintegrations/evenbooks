import * as fs from 'fs';
import * as path from 'path';
import { DeleteCurrencyService } from '@/modules/Currencies/commands/DeleteCurrency.service';
import {
  CURRENCY_USAGE_TABLES,
  assertCurrencyNotInUse,
  isFxFeedConfigured,
} from './currency-in-use';

/**
 * A fake tenant knex: `knex(table).where(..).select(..).first()` answers with a
 * row when `table` is in `used`. Records each table and code queried.
 */
const fakeKnex = (used: string[] = []) => {
  const queried: string[] = [];
  const codes: string[] = [];
  const knex: any = (table: string) => {
    queried.push(table);
    const b: any = {
      where: (_c: string, code: string) => {
        codes.push(code);
        return b;
      },
      select: () => b,
      first: async () => (used.includes(table) ? { id: 1 } : undefined),
    };
    return b;
  };
  return { tenantKnex: () => knex, queried, codes };
};

const MIGRATIONS_DIR = path.resolve(
  __dirname,
  '../../../database/tenant/migrations',
);

/** The `up` body of a migration: from its `up` export to its `down` export. */
const upBody = (src: string): string => {
  const up = src.search(
    /exports\.up\s*=|export\s+(?:async\s+)?function\s+up\b|export\s+const\s+up\b/,
  );
  const down = src.search(
    /exports\.down\s*=|export\s+(?:async\s+)?function\s+down\b|export\s+const\s+down\b/,
  );
  const start = Math.max(up, 0);
  return down > start ? src.slice(start, down) : src.slice(start);
};

/**
 * Tenant tables that end up with a currency_code column: replays every
 * migration's `up` in filename order, adding on `string('currency_code'` and
 * removing on `dropColumn('currency_code')` or a dropped table.
 */
const tablesWithCurrencyCode = (): Set<string> => {
  const tables = new Set<string>();
  const token =
    /(?:createTable|createTableIfNotExists|alterTable|\.table)\(\s*['"]([a-z_]+)['"]|string\(\s*['"]currency_code['"]|dropColumns?\(([^)]*)\)|dropTable(?:IfExists)?\(\s*['"]([a-z_]+)['"]/g;
  for (const file of fs.readdirSync(MIGRATIONS_DIR).sort()) {
    const src = upBody(
      fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'),
    );
    let current: string | undefined;
    for (const m of src.matchAll(token)) {
      if (m[1]) current = m[1];
      else if (m[3]) tables.delete(m[3]);
      else if (m[2] !== undefined) {
        if (current && /['"]currency_code['"]/.test(m[2])) {
          tables.delete(current);
        }
      } else if (current) tables.add(current);
    }
  }
  return tables;
};

const service = (used: string[], deleted: string[]) => {
  const lookups: string[] = [];
  const currency = () => ({
    query: () => {
      const b: any = {
        findOne: (_c: string, code: string) => {
          lookups.push(code);
          return b;
        },
        throwIfNotFound: async () => ({ currencyCode: 'EUR' }),
        where: (_c: string, code: string) => {
          b.code = code;
          return b;
        },
        delete: async () => {
          deleted.push(b.code);
          return 1;
        },
      };
      return b;
    },
  });
  const knex = fakeKnex(used);
  const svc = new DeleteCurrencyService(
    currency as any,
    { getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }) } as any,
    knex.tenantKnex as any,
  );
  return { svc, knex, lookups };
};

describe('Deleting a currency (M8-FX)', () => {
  it('refuses a currency used by a customer or vendor', async () => {
    const deleted: string[] = [];
    await expect(
      service(['contacts'], deleted).svc.deleteCurrency('EUR'),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_IN_USE',
      message: expect.stringContaining('customers or vendors'),
    });
    expect(deleted).toEqual([]);
  });

  it('refuses a currency used by an account', async () => {
    await expect(
      assertCurrencyNotInUse(fakeKnex(['accounts']).tenantKnex, 'EUR'),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_IN_USE',
      httpStatus: 400,
      payload: { currencyCode: 'EUR', usedBy: ['accounts'] },
    });
  });

  it.each([
    'manual_journals',
    'expenses_transactions',
    'sales_invoices',
    'bills',
    'payment_receives',
    'uncategorized_cashflow_transactions',
    'ob_bank_deposits',
    'ob_purchase_orders',
  ])('refuses a currency used by a transaction (%s)', async (table) => {
    const deleted: string[] = [];
    const err = await service([table], deleted)
      .svc.deleteCurrency('EUR')
      .catch((e) => e);
    expect(err).toMatchObject({
      errorType: 'CURRENCY_IN_USE',
      payload: { currencyCode: 'EUR', usedBy: ['transactions'] },
    });
    // Generic wording: never names the table.
    expect(err.message).toBe(
      "EUR can't be deleted: it is used by transactions.",
    );
    expect(deleted).toEqual([]);
  });

  it('stops at the first table that uses the currency', async () => {
    const knex = fakeKnex(['accounts', 'bills']);
    await expect(
      assertCurrencyNotInUse(knex.tenantKnex, 'EUR'),
    ).rejects.toMatchObject({ payload: { usedBy: ['accounts'] } });
    expect(knex.queried).toEqual(['contacts', 'accounts']);
  });

  it('checks every table when the currency is unused', async () => {
    const knex = fakeKnex([]);
    await expect(
      assertCurrencyNotInUse(knex.tenantKnex, 'EUR'),
    ).resolves.toBeUndefined();
    expect(knex.queried).toEqual(CURRENCY_USAGE_TABLES.map(([t]) => t));
    expect(new Set(knex.codes)).toEqual(new Set(['EUR']));
  });

  it('covers every tenant table that stores a currency code', () => {
    const withCurrency = tablesWithCurrencyCode();
    // The scan honours drops: items.currency_code is removed by 20220128121920.
    expect(withCurrency.has('items')).toBe(false);
    expect(withCurrency.has('contacts')).toBe(true);
    const own = ['currencies', 'exchange_rates', 'ob_exchange_rates'];
    const checked = CURRENCY_USAGE_TABLES.map(([t]) => t);
    const missing = [...withCurrency].filter(
      (t) => !own.includes(t) && !checked.includes(t),
    );
    expect(missing).toEqual([]);
    // Every guarded table really has the column, so no query can 500.
    const stale = checked.filter((t) => !withCurrency.has(t));
    expect(stale).toEqual([]);
    expect(withCurrency.size).toBeGreaterThan(30);
  });

  it('refuses the home currency, whatever its case', async () => {
    await expect(
      service([], []).svc.deleteCurrency('USD'),
    ).rejects.toMatchObject({ errorType: 'CANNOT_DELETE_BASE_CURRENCY' });
    await expect(
      service([], []).svc.deleteCurrency('usd'),
    ).rejects.toMatchObject({ errorType: 'CANNOT_DELETE_BASE_CURRENCY' });
  });

  it('deletes an unused currency, upper-casing the code', async () => {
    const deleted: string[] = [];
    const { svc, knex, lookups } = service([], deleted);
    await expect(svc.deleteCurrency('eur')).resolves.toBeUndefined();
    expect(lookups).toEqual(['EUR']);
    expect(new Set(knex.codes)).toEqual(new Set(['EUR']));
    expect(deleted).toEqual(['EUR']);
  });
});

describe('FX feed status', () => {
  it('is configured only when an Open Exchange Rates app id is set', () => {
    expect(isFxFeedConfigured({})).toBe(false);
    expect(isFxFeedConfigured({ OPEN_EXCHANGE_RATE_APP_ID: '  ' })).toBe(false);
    expect(isFxFeedConfigured({ OPEN_EXCHANGE_RATE_APP_ID: 'abc' })).toBe(true);
  });
});
