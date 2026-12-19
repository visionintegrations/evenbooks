import { EventEmitter2 } from '@nestjs/event-emitter';
import { Ledger } from './Ledger';
import { LedgerStorageService } from './LedgerStorage.service';
import { LedegrAccountsStorage } from './LedgetAccountStorage.service';
import { LedgerContactsBalanceStorage } from './LedgerContactStorage.service';
import { createOfflineKnex, hooksSettled } from '../ob/TrialRun/testing';
import { rollbackTrialRun } from '../Tenancy/TenancyDB/TransactionsHooks';

describe('LedgerStorageService', () => {
  it('rejects deleting a journal entry that is part of a reconciliation', async () => {
    const accountTransactionModel = jest.fn(() => ({
      query: () => ({
        whereIn: () => ({
          forUpdate: () => ({
            select: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    }));
    const reconciliationTransactionModel = jest.fn(() => ({
      query: () => ({
        whereIn: () => ({
          select: () => ({
            first: jest.fn().mockResolvedValue({ reconciliationId: 7 }),
          }),
        }),
      }),
    }));
    const ledgerEntriesService = { deleteEntries: jest.fn() };

    const service = new LedgerStorageService(
      {} as any,
      {} as any,
      ledgerEntriesService as any,
      accountTransactionModel as any,
      reconciliationTransactionModel as any,
      {} as any,
      new EventEmitter2(),
    );

    const ledger = new Ledger([{ entryId: 1001 } as any]);

    await expect(service.delete(ledger)).rejects.toMatchObject({
      errorType: 'BANK_RECONCILIATION_TRANSACTION_LOCKED',
      payload: { reconciliationId: 7 },
    });
    expect(ledgerEntriesService.deleteEntries).not.toHaveBeenCalled();
  });

  it('does not revert balances again when another delete already removed the entries', async () => {
    // The plain read sees the snapshot with the rows another transaction
    // already deleted and committed; the locking read sees the latest rows.
    const staleRow = {
      id: 1001,
      accountId: 10,
      credit: 0,
      debit: 100,
      basis: 'accrual',
      account: { accountNormal: 'debit' },
    };
    const queryBuilder = () => {
      let locked = false;
      const builder: any = {
        modify: () => builder,
        whereIn: () => builder,
        withGraphFetched: () => builder,
        select: () => builder,
        forUpdate: () => {
          locked = true;
          return builder;
        },
        then: (resolve: any, reject: any) =>
          Promise.resolve(locked ? [] : [staleRow]).then(resolve, reject),
      };
      return builder;
    };
    const accountTransactionModel = jest.fn(() => ({ query: queryBuilder }));
    const reconciliationTransactionModel = jest.fn(() => ({
      query: () => ({
        whereIn: () => ({
          select: () => ({
            first: jest.fn().mockResolvedValue(undefined),
          }),
        }),
      }),
    }));
    const ledgerEntriesService = { deleteEntries: jest.fn() };
    const ledgerAccountsBalance = { saveAccountsBalance: jest.fn() };
    const ledgerContactsBalance = { saveContactsBalance: jest.fn() };
    const ledgerClickHouseSink = { onLedgerDeleted: jest.fn() };

    const service = new LedgerStorageService(
      ledgerContactsBalance as any,
      ledgerAccountsBalance as any,
      ledgerEntriesService as any,
      accountTransactionModel as any,
      reconciliationTransactionModel as any,
      ledgerClickHouseSink as any,
      new EventEmitter2(),
    );

    await service.deleteByReference(1, 'Journal');

    const ledger = ledgerAccountsBalance.saveAccountsBalance.mock.calls[0][0];
    expect(ledger.getEntries()).toEqual([]);
    expect(ledgerClickHouseSink.onLedgerDeleted).toHaveBeenCalledWith([]);
  });

  it('syncs the deleted entries to the analytics store after the commit only', async () => {
    const rows = [{ accountId: 10, credit: 0, debit: 100, basis: 'accrual' }];
    const rowsQuery: any = {
      whereIn: () => rowsQuery,
      forUpdate: () => rowsQuery,
      select: jest.fn().mockResolvedValue(rows),
    };
    const reconciliationQuery: any = {
      whereIn: () => reconciliationQuery,
      select: () => reconciliationQuery,
      first: jest.fn().mockResolvedValue(undefined),
    };
    const ledgerClickHouseSink = { onLedgerDeleted: jest.fn() };
    const service = new LedgerStorageService(
      { saveContactsBalance: jest.fn() } as any,
      { saveAccountsBalance: jest.fn() } as any,
      { deleteEntries: jest.fn() } as any,
      (() => ({ query: () => rowsQuery })) as any,
      (() => ({ query: () => reconciliationQuery })) as any,
      ledgerClickHouseSink as any,
      new EventEmitter2(),
    );
    const ledger = new Ledger([{ entryId: 1 } as any]);
    const { db } = createOfflineKnex();

    const trialRun = await db.transaction();
    await service.delete(ledger, trialRun);
    await rollbackTrialRun(trialRun);
    await hooksSettled();
    expect(ledgerClickHouseSink.onLedgerDeleted).not.toHaveBeenCalled();

    const trx = await db.transaction();
    await service.delete(ledger, trx);
    await hooksSettled();
    expect(ledgerClickHouseSink.onLedgerDeleted).not.toHaveBeenCalled();
    await trx.commit();
    await hooksSettled();
    expect(ledgerClickHouseSink.onLedgerDeleted).toHaveBeenCalledTimes(1);
    expect(ledgerClickHouseSink.onLedgerDeleted).toHaveBeenCalledWith(rows);
    await db.destroy();
  });
  describe('commit propagates balance-update failures', () => {
    // Evenbooks made the account/contact balance updates sequential (the upstream
    // async.queue swallowed task errors). A failed update, e.g. an InnoDB deadlock that
    // rolled the transaction back, must reject the commit.
    const deadlock = Object.assign(new Error('Deadlock found'), {
      code: 'ER_LOCK_DEADLOCK',
    });
    const entry = {
      accountId: 10,
      contactId: 20,
      debit: 100,
      credit: 0,
      currencyCode: 'USD',
      accountNormal: 'debit',
      basis: 'accrual',
    } as any;
    // Evenbooks M8-FX: commit refuses an unbalanced ledger, so the fixture
    // carries the offsetting credit.
    const offset = {
      accountId: 30,
      debit: 0,
      credit: 100,
      currencyCode: 'USD',
      accountNormal: 'credit',
      basis: 'accrual',
    } as any;
    const modelProxy = () => ({
      query: () => ({
        findById: async () => ({ id: 10, currencyCode: 'USD' }),
        whereIn: async () => [],
      }),
    });
    const tenancyContext = {
      getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }),
    };

    const build = () => {
      const accounts = new LedegrAccountsStorage(
        tenancyContext as any,
        { getDependencyGraph: async () => ({ dependantsOf: () => [] }) } as any,
        modelProxy as any,
      );
      const contacts = new LedgerContactsBalanceStorage(
        tenancyContext as any,
        modelProxy as any,
        modelProxy as any,
      );
      const accountSpy = jest.fn().mockResolvedValue(undefined);
      const contactSpy = jest.fn().mockResolvedValue(undefined);
      (accounts as any).saveAccountBalance = accountSpy;
      (contacts as any).saveContactBalance = contactSpy;
      const service = new LedgerStorageService(
        contacts,
        accounts,
        { saveEntries: jest.fn().mockResolvedValue(undefined) } as any,
        jest.fn() as any,
        jest.fn() as any,
        { onLedgerCommitted: jest.fn() } as any,
        new EventEmitter2(),
      );
      return { service, accountSpy, contactSpy };
    };

    it('resolves when every balance update succeeds', async () => {
      const { service, accountSpy, contactSpy } = build();
      await expect(
        service.commit(new Ledger([entry, offset])),
      ).resolves.toBeUndefined();
      expect(accountSpy).toHaveBeenCalledWith(10, 100, undefined);
      expect(contactSpy).toHaveBeenCalled();
    });

    it('rejects when saveAccountBalance rejects', async () => {
      const { service, accountSpy } = build();
      accountSpy.mockRejectedValue(deadlock);
      await expect(service.commit(new Ledger([entry, offset]))).rejects.toBe(
        deadlock,
      );
    });

    it('writes nothing after a failed entry', async () => {
      const { service, accountSpy, contactSpy } = build();
      (service as any).ledgerEntriesService.saveEntries.mockRejectedValue(
        deadlock,
      );
      await expect(service.commit(new Ledger([entry, offset]))).rejects.toBe(
        deadlock,
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(accountSpy).not.toHaveBeenCalled();
      expect(contactSpy).not.toHaveBeenCalled();
    });

    it('rejects when saveContactBalance rejects', async () => {
      const { service, contactSpy } = build();
      contactSpy.mockRejectedValue(deadlock);
      await expect(service.commit(new Ledger([entry, offset]))).rejects.toBe(
        deadlock,
      );
    });
  });
  describe('Evenbooks M8-FX: home currency of a foreign commit', () => {
    // 1.00 EUR @1.0051 on both sides: foreign entries, so the rounding scale
    // depends on the home currency and must never be guessed.
    const foreign = (over: any) =>
      ({
        currencyCode: 'EUR',
        exchangeRate: 1.0051,
        basis: 'accrual',
        transactionType: 'Journal',
        transactionId: 1,
        ...over,
      }) as any;
    const ledger = () =>
      new Ledger([
        foreign({ accountId: 10, debit: 1.0051, credit: 0 }),
        foreign({ accountId: 30, debit: 0, credit: 1.0051 }),
      ]);
    const build = (tenancyContext?: any) => {
      const saveEntries = jest.fn().mockResolvedValue(undefined);
      const service = new LedgerStorageService(
        { saveContactsBalance: jest.fn() } as any,
        { saveAccountsBalance: jest.fn() } as any,
        { saveEntries } as any,
        jest.fn() as any,
        jest.fn() as any,
        { onLedgerCommitted: jest.fn() } as any,
        new EventEmitter2(),
        tenancyContext,
      );
      return { service, saveEntries };
    };

    it('refuses the commit when the tenant cannot be resolved (no silent 2-decimal fallback)', async () => {
      const { service, saveEntries } = build({
        getTenantMetadata: () => Promise.reject(new Error('Tenant not found')),
      });
      await expect(service.commit(ledger())).rejects.toMatchObject({
        errorType: 'LEDGER_HOME_CURRENCY_UNRESOLVED',
        payload: { cause: 'tenant_lookup_failed' },
      });
      expect(saveEntries).not.toHaveBeenCalled();
    });

    it('refuses the commit when the tenant has no base currency', async () => {
      const { service, saveEntries } = build({
        getTenantMetadata: async () => ({}),
      });
      await expect(service.commit(ledger())).rejects.toMatchObject({
        errorType: 'LEDGER_HOME_CURRENCY_UNRESOLVED',
        payload: { cause: 'no_base_currency' },
      });
      expect(saveEntries).not.toHaveBeenCalled();
    });

    it('refuses the commit when no tenancy context is available', async () => {
      const { service } = build(undefined);
      await expect(service.commit(ledger())).rejects.toMatchObject({
        errorType: 'LEDGER_HOME_CURRENCY_UNRESOLVED',
        payload: { cause: 'no_tenancy_context' },
      });
    });

    it('rounds to the home currency scale once resolved (KWD: 3 decimals)', async () => {
      const { service, saveEntries } = build({
        getTenantMetadata: async () => ({ baseCurrency: 'KWD' }),
      });
      await service.commit(ledger());
      const saved = saveEntries.mock.calls[0][0].getEntries();
      expect(saved.map((e: any) => e.debit + e.credit)).toEqual([1.005, 1.005]);
    });

    it('passes the tax payable accounts to the guard (R10: tax keeps round(tax x rate))', async () => {
      // Cash-basis style: income and tax lines both carry taxRateId, no
      // indexGroup. 6 x 1.00 EUR + 1.20 EUR tax @1.005, A/R = 7.24.
      const line = (over: any) =>
        foreign({ exchangeRate: 1.005, taxRateId: 4, debit: 0, ...over });
      const taxLedger = new Ledger([
        foreign({ exchangeRate: 1.005, accountId: 1, debit: 7.236, credit: 0 }),
        ...[0, 1, 2, 3, 4, 5].map((i) =>
          line({ accountId: 10 + i, credit: 1.005 }),
        ),
        line({ accountId: 2, credit: 1.206 }),
      ]);
      const where = jest.fn().mockResolvedValue([{ id: 2 }]);
      const accountModel = () => ({
        query: () => ({ where: () => ({ select: where }) }),
      });
      const saveEntries = jest.fn().mockResolvedValue(undefined);
      const service = new LedgerStorageService(
        { saveContactsBalance: jest.fn() } as any,
        { saveAccountsBalance: jest.fn() } as any,
        { saveEntries } as any,
        jest.fn() as any,
        jest.fn() as any,
        { onLedgerCommitted: jest.fn() } as any,
        new EventEmitter2(),
        { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
        accountModel as any,
      );
      await service.commit(taxLedger);
      const saved = saveEntries.mock.calls[0][0].getEntries();
      expect(saved.find((e: any) => e.accountId === 2).credit).toBe(1.21);
      expect(saved[0].debit).toBe(7.24);
    });
  });
});
