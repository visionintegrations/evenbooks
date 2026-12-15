import { FxRevaluationService } from './FxRevaluation.service';
import { documentItem } from './fx-revaluation';

/**
 * Evenbooks M8-FX R8 (service rules): closing date on D and D+1 before any
 * write, re-run voids the earlier run of the date first, void reverses both
 * journals and is refused twice, nothing to post is an error.
 */
const item = documentItem('invoice', {
  id: 1,
  number: 'INV-1',
  contactId: 7,
  accountId: 11,
  accountNormal: 'debit',
  currencyCode: 'EUR',
  total: 200,
  rate: 1.1,
  payments: [50],
});

const values: any[] = [];
const patches: any[] = [];
const chain = (
  result: any,
  calls: string[],
  name: string,
  opts: { insertError?: any } = {},
) => {
  const q: any = {};
  for (const m of [
    'where',
    'whereNull',
    'orderBy',
    'withGraphFetched',
    'onBuild',
    'first',
  ]) {
    q[m] = () => (calls.push(`${name}.${m}`), q);
  }
  q.forUpdate = () => (calls.push(`${name}.forUpdate`), q);
  q.findById = (id: number) => (calls.push(`${name}.findById:${id}`), q);
  q.patch = async (v: any) => (calls.push(`${name}.patch`), patches.push(v), v);
  q.insertAndFetch = async (v: any) => {
    calls.push(`${name}.insert`);
    if (opts.insertError) throw opts.insertError;
    values.push(v);
    return { id: 42, ...v };
  };
  q.then = (resolve: any) => resolve(result());
  return q;
};

const make = (
  opts: { previous?: any[]; locked?: string[]; insertError?: any } = {},
) => {
  values.length = 0;
  patches.length = 0;
  const calls: string[] = [];
  const runs: any[] = opts.previous ?? [];
  const runModel = () => ({
    query: () =>
      chain(() => runs, calls, 'run', { insertError: opts.insertError }),
  });
  const ledgerRows: any[] = [];
  const transactionModel = () => ({
    query: () => chain(() => ledgerRows, calls, 'gl'),
  });
  const ledgerStorage = {
    commit: jest.fn(async (ledger: any) => {
      calls.push(`commit:${ledger.entries.length}`);
    }),
  };
  const lockingGuard = {
    transactionsLockingGuard: jest.fn(async (date: string) => {
      calls.push(`lock:${date}`);
      if (opts.locked?.includes(date))
        throw new Error('TRANSACTIONS_DATE_LOCKED');
    }),
  };
  const trx: any = (table: string) => {
    const q: any = {
      where: () => q,
      first: async () => (table === 'accounts' ? { id: 99 } : undefined),
    };
    return q;
  };
  const uow = { withTransaction: (fn: any) => fn(trx) };
  const service = new FxRevaluationService(
    uow as any,
    { get: () => 1 } as any,
    { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    { resolve: async () => '1.250000000' } as any,
    ledgerStorage as any,
    lockingGuard as any,
    runModel as any,
    transactionModel as any,
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({})) as any,
  );
  jest.spyOn(service, 'loadItems').mockResolvedValue([item]);
  return { service, calls, ledgerStorage, lockingGuard, ledgerRows, runs };
};

describe('FxRevaluationService.create', () => {
  it('checks the closing date on D and D+1 before writing, then posts the journal and its reversal', async () => {
    const { service, calls } = make();
    const run = await service.create({ date: '2026-12-31' });
    expect(calls.slice(0, 2)).toEqual(['lock:2026-12-31', 'lock:2027-01-01']);
    expect(calls.filter((c) => c.startsWith('commit'))).toEqual([
      'commit:2',
      'commit:2',
    ]);
    expect(run).toMatchObject({
      id: 42,
      date: '2026-12-31',
      reversalDate: '2027-01-01',
      status: 'posted',
      gainLoss: 22.5,
      rates: [{ currencyCode: 'EUR', rate: '1.250000000' }],
    });
  });

  it('refuses when D+1 is in a closed period, before anything is written', async () => {
    const { service, calls } = make({ locked: ['2027-01-01'] });
    await expect(service.create({ date: '2026-12-31' })).rejects.toThrow(
      'TRANSACTIONS_DATE_LOCKED',
    );
    expect(
      calls.some((c) => c.startsWith('commit') || c === 'run.insert'),
    ).toBe(false);
  });

  it('re-running a date voids the earlier run first', async () => {
    const previous = {
      id: 5,
      date: '2026-12-31',
      journalType: 'ObFxRevaluation',
      reversalType: 'ObFxRevaluationReversal',
    };
    const { service, calls, ledgerRows } = make({ previous: [previous] });
    ledgerRows.push(
      {
        id: 1,
        accountId: 11,
        debit: 10,
        credit: 0,
        date: '2026-12-31',
        referenceType: 'ObFxRevaluation',
        referenceId: 5,
        account: { accountNormal: 'debit' },
      },
      {
        id: 2,
        accountId: 99,
        debit: 0,
        credit: 10,
        date: '2026-12-31',
        referenceType: 'ObFxRevaluation',
        referenceId: 5,
        account: { accountNormal: 'debit' },
      },
    );
    await service.create({ date: '2026-12-31' });
    const voidPatch = calls.indexOf('run.patch');
    const insert = calls.indexOf('run.insert');
    expect(voidPatch).toBeGreaterThan(-1);
    expect(voidPatch).toBeLessThan(insert);
  });

  it('nothing to revalue is an error, not an empty journal', async () => {
    const { service } = make();
    await expect(
      service.create({ date: '2026-12-31', rates: { EUR: '1.1' } }),
    ).rejects.toMatchObject({ errorType: 'FX_REVALUATION_NOTHING_TO_POST' });
  });

  it('a posted run holds its date in posted_date (unique), so a second posted run of D is impossible', async () => {
    const { service } = make();
    await service.create({ date: '2026-12-31' });
    expect(values[0]).toMatchObject({ postedDate: '2026-12-31' });
  });

  it('a concurrent run of the same date that loses the unique index is refused clearly', async () => {
    const { service } = make({
      insertError: Object.assign(new Error('Duplicate entry'), {
        code: 'ER_DUP_ENTRY',
      }),
    });
    await expect(service.create({ date: '2026-12-31' })).rejects.toMatchObject({
      errorType: 'FX_REVALUATION_ALREADY_POSTED',
    });
  });

  it('rate keys are upper-cased; malformed codes and currencies with nothing open are refused', async () => {
    const { service } = make();
    const run: any = await service.create({
      date: '2026-12-31',
      rates: { eur: '1.3' },
    });
    expect(run.rates).toEqual([{ currencyCode: 'EUR', rate: '1.300000000' }]);
    await expect(
      service.create({ date: '2026-12-31', rates: { EURO: '1.3' } }),
    ).rejects.toMatchObject({
      errorType: 'FX_REVALUATION_INVALID_CURRENCY_CODE',
    });
    await expect(
      service.create({ date: '2026-12-31', rates: { GBP: '0.8' } }),
    ).rejects.toMatchObject({ errorType: 'FX_REVALUATION_RATE_UNUSED' });
  });

  it('an invalid entered rate is refused', async () => {
    const { service } = make();
    await expect(
      service.create({ date: '2026-12-31', rates: { EUR: '-1' } }),
    ).rejects.toMatchObject({ errorType: 'INVALID_EXCHANGE_RATE' });
  });
});

describe('FxRevaluationService.realized', () => {
  it('refuses a start date after the end date', async () => {
    const { service } = make();
    await expect(
      service.realized({ fromDate: '2026-12-31', toDate: '2026-01-01' }),
    ).rejects.toMatchObject({
      errorType: 'FX_REVALUATION_INVALID_DATE_RANGE',
    });
  });
});

describe('FxRevaluationService.void', () => {
  it('refuses a run that is already voided', async () => {
    const { service } = make({
      previous: [{ id: 5, voidedAt: '2026-12-31 10:00:00' }],
    });
    // findById resolves to the list stub; take its first element.
    jest
      .spyOn(service as any, 'findRun')
      .mockResolvedValue({ id: 5, voidedAt: '2026-12-31 10:00:00' });
    await expect(service.void(5)).rejects.toMatchObject({
      errorType: 'FX_REVALUATION_ALREADY_VOIDED',
    });
  });

  it('voiding clears posted_date so the date can be revalued again', async () => {
    const { service } = make();
    jest
      .spyOn(service as any, 'findRun')
      .mockResolvedValue({ id: 5, journalType: 'A', reversalType: 'B' });
    await service.void(5);
    expect(patches[0]).toMatchObject({ postedDate: null });
  });
});

describe('FxRevaluationService account items: foreign bank deposits (slice 3)', () => {
  it('50 EUR received @1.12, deposited @1.15, revalued @1.20: the bank is 50 EUR and revalues to 60.00', async () => {
    const { service } = make();
    const tables: Record<string, any[]> = {
      accounts: [
        { id: 5, name: 'EUR bank', currencyCode: 'EUR', accountType: 'bank' },
      ],
      // The deposit's single bank row: the item's own home value (50 x 1.12),
      // stored with the deposit rate.
      accounts_transactions: [
        {
          accountId: 5,
          debit: 56,
          credit: 0,
          rate: 1.15,
          currencyCode: 'EUR',
          referenceType: 'BankDeposit',
          referenceId: 3,
        },
      ],
      ob_bank_deposits: [{ id: 3, amount: 50, accountId: 5 }],
    };
    const trx: any = (table: string) => {
      const q: any = {};
      for (const m of [
        'where',
        'whereIn',
        'whereNot',
        'whereNotIn',
        'whereNotNull',
        'select',
      ]) {
        q[m] = () => q;
      }
      q.then = (res: any, rej: any) =>
        Promise.resolve(tables[table] ?? []).then(res, rej);
      return q;
    };
    const [bank] = await (service as any).accountItems(
      trx,
      '2026-12-31',
      'USD',
    );
    expect(bank.notRevalued).toBeFalsy();
    expect(bank.foreignOpen).toBe(5000n);
    expect(bank.bookedHome).toBe(5600n);
    const { revalueItems } = await import('./fx-revaluation');
    const [line] = revalueItems([bank], { EUR: '1.20' });
    expect(line.revaluedHome).toBe(6000n);
    expect(line.adjustment).toBe(400n);
  });
});
