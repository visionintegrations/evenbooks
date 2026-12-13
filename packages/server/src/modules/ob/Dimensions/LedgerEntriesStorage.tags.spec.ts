import { LedgerEntriesStorageService } from '@/modules/Ledger/LedgerEntriesStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';

/**
 * Objection only supports array inserts on PostgreSQL; on MySQL an entry with
 * two tags (class + location) must be stored row by row, or the tags are lost
 * (the save queue swallows the error).
 */
describe('LedgerEntriesStorageService tracking tags (A2)', () => {
  it('stores every tag of an entry with single-row inserts', async () => {
    const tagRows: any[] = [];
    const tagInsert = jest.fn(async (row: any) => {
      if (Array.isArray(row))
        throw new Error('batch insert only works with Postgresql');
      tagRows.push(row);
      return row;
    });
    const txnModel = () => ({
      query: () => ({ insertAndFetch: async (t: any) => ({ ...t, id: 77 }) }),
    });
    const tagModel = () => ({ query: () => ({ insert: tagInsert }) });
    const service = new LedgerEntriesStorageService(
      txnModel as any,
      tagModel as any,
    );

    await service.saveEntries(
      new Ledger([
        {
          credit: 300,
          debit: 0,
          accountId: 400,
          index: 1,
          trackingCategories: [
            { categoryId: 1, optionId: 10 },
            { categoryId: 2, optionId: 20 },
          ],
        } as any,
      ]),
    );
    expect(tagRows).toEqual([
      { accountTransactionId: 77, categoryId: 1, optionId: 10 },
      { accountTransactionId: 77, categoryId: 2, optionId: 20 },
    ]);
  });
});

describe('LedgerEntriesStorageService errors (A2)', () => {
  it('rejects when a tag insert fails, so the transaction aborts', async () => {
    const txnModel = () => ({
      query: () => ({ insertAndFetch: async (t: any) => ({ ...t, id: 5 }) }),
    });
    const tagModel = () => ({
      query: () => ({
        insert: async () => {
          throw new Error('fk violation');
        },
      }),
    });
    const service = new LedgerEntriesStorageService(
      txnModel as any,
      tagModel as any,
    );
    await expect(
      service.saveEntries(
        new Ledger([
          {
            credit: 1,
            debit: 0,
            accountId: 1,
            index: 1,
            trackingCategories: [{ categoryId: 1, optionId: 1 }],
          } as any,
        ]),
      ),
    ).rejects.toThrow('fk violation');
  });
});
