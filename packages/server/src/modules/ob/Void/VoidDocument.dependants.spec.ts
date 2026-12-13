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

  it.each([
    ['PaymentReceive', 'payment_received'],
    ['SaleReceipt', 'sale_receipt'],
  ])('blocks a %s held in a live bank deposit (A5)', async (type, key) => {
    const descriptor = VOID_DOCUMENTS_BY_TYPE.get(type);
    const trx = fakeTrx({
      obBankDepositLines: [{ id: 3, activeSourceKey: `${key}:9` }],
    });
    await expect(
      assertNoDependantRows(descriptor, 9, trx),
    ).rejects.toMatchObject({ errorType: 'DOCUMENT_HAS_DEPENDANTS' });
    await expect(
      assertNoDependantRows(descriptor, 10, trx),
    ).resolves.toBeUndefined();
  });

  it('ignores a dependant table the tenant does not have yet', async () => {
    const missing: any = () => ({
      where: () => ({
        first: async () => {
          throw Object.assign(new Error('no table'), {
            code: 'ER_NO_SUCH_TABLE',
          });
        },
      }),
    });
    await expect(
      assertNoDependantRows(
        VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive'),
        9,
        missing,
      ),
    ).resolves.toBeUndefined();
  });
});
