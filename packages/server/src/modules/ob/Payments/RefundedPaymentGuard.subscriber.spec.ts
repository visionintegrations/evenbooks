import { RefundedPaymentGuardSubscriber } from './RefundedPaymentGuard.subscriber';

/** Evenbooks M7d (D7): a payment with a refund document cannot be edited or deleted. */
const trxWith = (row: unknown): any => {
  const b: any = {
    where: () => b,
    first: async () => row,
  };
  return () => b;
};

describe('RefundedPaymentGuardSubscriber (M7d)', () => {
  const guard = new RefundedPaymentGuardSubscriber();
  const payload = (row: unknown) =>
    ({ oldPaymentReceive: { id: 9 }, trx: trxWith(row) }) as any;

  it('refuses to edit or delete a payment with a live refund document', async () => {
    await expect(guard.guardEditing(payload({ id: 1 }))).rejects.toMatchObject({
      errorType: 'PAYMENT_HAS_REFUNDS',
    });
    await expect(guard.guardDeleting(payload({ id: 1 }))).rejects.toMatchObject(
      { errorType: 'PAYMENT_HAS_REFUNDS' },
    );
  });

  it('lets a payment without refund documents through', async () => {
    await expect(
      guard.guardEditing(payload(undefined)),
    ).resolves.toBeUndefined();
    await expect(
      guard.guardDeleting(payload(undefined)),
    ).resolves.toBeUndefined();
  });

  it('ignores a tenant that does not have the refunds table yet', async () => {
    const missing: any = () => ({
      where: () => ({
        first: async () => {
          throw Object.assign(
            new Error("Table 'db.ob_payment_refunds' doesn't exist"),
            {
              code: 'ER_NO_SUCH_TABLE',
            },
          );
        },
      }),
    });
    await expect(
      guard.guardEditing({ oldPaymentReceive: { id: 9 }, trx: missing } as any),
    ).resolves.toBeUndefined();
  });
});
