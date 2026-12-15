import { EventEmitter2 } from '@nestjs/event-emitter';
import { Ledger } from './Ledger';
import { LedgerStorageService } from './LedgerStorage.service';
import { LedegrAccountsStorage } from './LedgetAccountStorage.service';
import { LedgerContactsBalanceStorage } from './LedgerContactStorage.service';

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

    it('rejects when saveContactBalance rejects', async () => {
      const { service, contactSpy } = build();
      contactSpy.mockRejectedValue(deadlock);
      await expect(service.commit(new Ledger([entry, offset]))).rejects.toBe(
        deadlock,
      );
    });
  });
});
