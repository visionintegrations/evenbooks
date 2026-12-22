import { EventEmitter2 } from '@nestjs/event-emitter';
import { OB_DOCUMENT_VOIDED_EVENT } from '@/modules/ob/Void/Void.events';
import { VoidDocumentService } from '@/modules/ob/Void/VoidDocument.service';
import { VoidDocumentDescriptor } from '@/modules/ob/Void/VoidDocuments.registry';
import { SalesTaxPeriodLockSubscriber } from './SalesTaxPeriodLock.subscriber';

/**
 * C2 tax return lock vs the A1 void flow. The Void module awaits `ob.document.voided`
 * inside its transaction (after the ledger reversal, before the commit), so the lock
 * subscriber throwing there must reject the void and roll the transaction back.
 */
describe('C2 tax return lock: void rolls back in a filed period', () => {
  const descriptor = {
    type: 'SaleInvoice',
    table: 'salesInvoices',
    glTypes: ['SaleInvoice'],
    dateColumn: 'invoiceDate',
    postedColumn: null,
    lockGroup: 'sales',
    abilitySubject: 'SaleInvoice',
    zeroColumns: [],
    lines: [],
  } as unknown as VoidDocumentDescriptor;
  const doc = { id: 7, invoiceDate: '2026-02-15' };

  const setup = (filed: boolean) => {
    const tx = { committed: false, rolledBack: false };
    // Chainable fake query builder: the document row for its table, nothing elsewhere.
    const trx: any = (table: string) => {
      const q: any = {};
      for (const m of ['where', 'whereIn', 'forUpdate', 'orderBy']) {
        q[m] = () => q;
      }
      q.first = async () => (table === descriptor.table ? doc : undefined);
      q.insert = async () => [1];
      q.update = async () => undefined;
      return q;
    };
    const uow = {
      withTransaction: async (cb: (t: any) => Promise<any>) => {
        try {
          const result = await cb(trx);
          tx.committed = true;
          return result;
        } catch (e) {
          tx.rolledBack = true;
          throw e;
        }
      },
    };
    const glQuery: any = {};
    for (const m of ['query', 'whereIn', 'where']) {
      glQuery[m] = () => glQuery;
    }
    glQuery.forUpdate = jest.fn(() => glQuery);
    glQuery.withGraphFetched = async () => [];
    const lock: any = {
      invoicePostedHits: jest.fn(async () => [
        { taxRateId: 10, date: '2026-02-15', basis: 'accrual' },
      ]),
      postedHits: jest.fn(async () => []),
      assertOpen: jest.fn(async () => {
        if (filed) {
          throw Object.assign(new Error('filed'), {
            errorType: 'SALES_TAX_PERIOD_FILED',
          });
        }
      }),
    };
    const sub = new SalesTaxPeriodLockSubscriber(lock);
    const emitter = new EventEmitter2();
    emitter.on(OB_DOCUMENT_VOIDED_EVENT, (p) => sub.onDocumentVoided(p));
    const commit = jest.fn(async () => undefined);
    const untick = jest.fn(async () => undefined);
    const lockDrafts = jest.fn(async () => undefined);
    const service = new VoidDocumentService(
      uow as any,
      (() => trx) as any,
      (() => glQuery) as any,
      { commit } as any,
      { deleteInventoryTransactions: jest.fn() } as any,
      { transactionsLockingGuard: jest.fn(async () => undefined) } as any,
      { record: jest.fn(async () => undefined) } as any,
      { get: () => 1 } as any,
      emitter,
      { untick, lockDrafts } as any,
    );
    return { commit, untick, lockDrafts, glQuery, service, tx, lock, trx };
  };

  it('rejects with SALES_TAX_PERIOD_FILED and rolls the void transaction back', async () => {
    const { service, tx, lock, trx } = setup(true);
    await expect(
      service.voidDocument(descriptor, 7, null),
    ).rejects.toMatchObject({ errorType: 'SALES_TAX_PERIOD_FILED' });
    expect(lock.invoicePostedHits).toHaveBeenCalledWith(7, trx);
    expect(tx.rolledBack).toBe(true);
    expect(tx.committed).toBe(false);
  });

  it('removes the ticks of the document before the ledger is reversed', async () => {
    const { service, untick, trx } = setup(false);
    await service.voidDocument(descriptor, 7, null);
    expect(untick).toHaveBeenCalledWith(
      descriptor.glTypes,
      7,
      expect.any(Array),
      trx,
    );
  });

  it('locks the reconciliations in progress before the ledger rows', async () => {
    const { service, lockDrafts, glQuery, trx } = setup(false);
    await service.voidDocument(descriptor, 7, null);
    expect(lockDrafts).toHaveBeenCalledWith(descriptor.glTypes, 7, trx);
    expect(lockDrafts.mock.invocationCallOrder[0]).toBeLessThan(
      glQuery.forUpdate.mock.invocationCallOrder[0],
    );
  });

  it('commits the void when the period is open', async () => {
    const { service, tx } = setup(false);
    await service.voidDocument(descriptor, 7, null);
    expect(tx.committed).toBe(true);
  });
});
