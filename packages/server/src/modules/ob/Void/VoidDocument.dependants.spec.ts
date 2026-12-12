import { assertNoDependantRows } from './VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from './VoidDocuments.registry';

const fakeTrx =
  (rows: Record<string, any[]>): any =>
  (table: string) => ({
    where: (col: string, id: number) => ({
      first: async () => (rows[table] || []).find((r) => r[col] === id),
    }),
  });

describe('assertNoDependantRows (A1)', () => {
  const bill = VOID_DOCUMENTS_BY_TYPE.get('Bill');

  it('blocks a bill with landed cost allocated to it', async () => {
    await expect(
      assertNoDependantRows(
        bill,
        7,
        fakeTrx({ billLocatedCosts: [{ id: 1, billId: 7 }] }),
      ),
    ).rejects.toMatchObject({ errorType: 'DOCUMENT_HAS_DEPENDANTS' });
  });

  it('allows a bill without allocations', async () => {
    await expect(
      assertNoDependantRows(
        bill,
        7,
        fakeTrx({ billLocatedCosts: [{ id: 1, billId: 8 }] }),
      ),
    ).resolves.toBeUndefined();
  });
});
