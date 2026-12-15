import { FinancialAuditLogSubscriber } from './FinancialAuditLog.subscriber';

/**
 * Evenbooks P9b follow-up: the `writtenoff` audit entry records the
 * base-currency amount exactly as the GL posts it (rounded half away from
 * zero to cents), never as a raw float product.
 */
describe('FinancialAuditLogSubscriber: sale invoice written off', () => {
  const writeoff = async (dueAmount: number, exchangeRate: number | null) => {
    const record = jest.fn().mockResolvedValue(undefined);
    const subscriber = new FinancialAuditLogSubscriber({ record } as any);
    await subscriber.onSaleInvoiceWrittenoff({
      saleInvoice: {
        id: 7,
        invoiceNo: 'INV-7',
        dueAmount,
        currencyCode: 'EUR',
        exchangeRate,
      },
      writeoffDTO: { date: '2026-12-01', expenseAccountId: 3, reason: 'Gone' },
      trx: undefined,
    } as any);
    expect(record).toHaveBeenCalledTimes(1);
    return record.mock.calls[0][0].metadata;
  };

  it('keeps the base-currency amount exact (33.33 x 1.1 = 36.66)', async () => {
    const metadata = await writeoff(33.33, 1.1);
    expect(metadata.amountLocal).toBe(36.66);
    expect(metadata.amount).toBe(33.33);
  });

  it('rounds half away from zero to cents, like the ledger', async () => {
    // 10.05 x 1.5 = 15.075 -> 15.08 (the raw float product is 15.075000000000001)
    expect((await writeoff(10.05, 1.5)).amountLocal).toBe(15.08);
  });

  it('treats a missing exchange rate as 1', async () => {
    expect((await writeoff(12.34, null)).amountLocal).toBe(12.34);
  });
});
