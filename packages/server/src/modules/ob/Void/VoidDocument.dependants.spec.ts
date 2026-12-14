import { assertNoDependantRows } from './VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from './VoidDocuments.registry';

const fakeTrx =
  (rows: Record<string, any[]>): any =>
  (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const b: any = {
      where: (col: string | Record<string, unknown>, id?: unknown) => {
        if (typeof col === 'string') filters.push((r) => r[col] === id);
        else
          Object.entries(col).forEach(([k, v]) =>
            filters.push((r) => r[k] === v),
          );
        return b;
      },
      first: async () =>
        (rows[table] || []).find((r) => filters.every((f) => f(r))),
    };
    return b;
  };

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

  it('M7d: blocks a payment with a live refund document, not one with only a void or failed refund', async () => {
    const descriptor = VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive');
    const refunds = (row: Record<string, unknown>) =>
      fakeTrx({ obPaymentRefunds: [{ id: 1, paymentReceivedId: 9, ...row }] });
    await expect(
      assertNoDependantRows(
        descriptor,
        9,
        refunds({ kind: 'document', status: 'succeeded' }),
      ),
    ).rejects.toMatchObject({
      errorType: 'DOCUMENT_HAS_DEPENDANTS',
      message: 'This payment has refunds recorded against it.',
    });
    for (const row of [
      { kind: 'void', status: 'succeeded' },
      { kind: null, status: 'failed' },
      { kind: 'none', status: 'succeeded' },
    ]) {
      await expect(
        assertNoDependantRows(descriptor, 9, refunds(row)),
      ).resolves.toBeUndefined();
    }
  });

  it('ignores a dependant table the tenant does not have yet', async () => {
    const missing: any = () => {
      const b: any = {
        where: () => b,
        first: async () => {
          throw Object.assign(new Error('no table'), {
            code: 'ER_NO_SUCH_TABLE',
          });
        },
      };
      return b;
    };
    await expect(
      assertNoDependantRows(
        VOID_DOCUMENTS_BY_TYPE.get('PaymentReceive'),
        9,
        missing,
      ),
    ).resolves.toBeUndefined();
  });
});
