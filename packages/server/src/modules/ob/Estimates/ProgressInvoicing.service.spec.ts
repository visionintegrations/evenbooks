import { primaryDimensionsFor } from '../PrimaryDimensions/PrimaryDimensions.testing';
import {
  PendingProgressInvoice,
  pendingProgressStore,
  ProgressInvoicingService,
} from './ProgressInvoicing.service';
import { ERRORS } from './Estimates.utils';

describe('ProgressInvoicingService.lockPendingEstimate', () => {
  const trx = {} as any;
  const pending = (amount: number): PendingProgressInvoice => ({
    estimateId: 7,
    percentage: null,
    lines: [{ estimateEntryIndex: 1, invoiceEntryIndex: 1, amount }],
    consumed: false,
  });
  const make = (remaining: number) => {
    const links = {
      getEstimate: jest.fn().mockResolvedValue({ isConvertedToInvoice: false }),
      getLinks: jest.fn().mockResolvedValue([]),
      lineProgress: jest.fn().mockReturnValue([{ index: 1, remaining }]),
    };
    const service = new ProgressInvoicingService(
      links as any,
      {} as any,
      (() => ({})) as any,
      primaryDimensionsFor().service,
      {
        resolve: async () => '1.000000000',
        baseCurrency: async () => 'USD',
      } as any,
    );
    return { links, service };
  };

  it('does nothing outside a progress invoice create', async () => {
    const { links, service } = make(100);
    await expect(service.lockPendingEstimate(trx)).resolves.toBe(false);
    expect(links.getEstimate).not.toHaveBeenCalled();
  });

  it('locks the estimate and its links before the invoice is written', async () => {
    const { links, service } = make(100);
    const p = pending(100);
    await expect(
      pendingProgressStore.run(p, () => service.lockPendingEstimate(trx)),
    ).resolves.toBe(true);
    expect(links.getEstimate).toHaveBeenCalledWith(7, trx, true);
    expect(links.getLinks).toHaveBeenCalledWith(7, trx, true);
    // The onCreated link step still runs afterwards.
    expect(p.consumed).toBe(false);
  });

  it('rejects the create when another invoice already used the remainder', async () => {
    const { service } = make(0);
    await expect(
      pendingProgressStore.run(pending(100), () =>
        service.lockPendingEstimate(trx),
      ),
    ).rejects.toMatchObject({
      errorType: ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
    });
  });
});

describe('ProgressInvoicingService document amounts under the estimate lock', () => {
  const trx = {} as any;
  // Estimate: one line (base 900), amount discount 100. Invoice #11 already billed 300 and its
  // discount was edited to 40, so this 600 invoice completes the estimate and takes 100 - 40.
  const make = () => {
    const links = {
      getEstimate: jest.fn().mockResolvedValue({
        isConvertedToInvoice: false,
        discount: 100,
        discountType: 'amount',
        adjustment: 0,
      }),
      getLinks: jest
        .fn()
        .mockResolvedValue([{ kind: 'progress', invoiceId: 11, lines: [] }]),
      lineProgress: jest
        .fn()
        .mockReturnValue([
          { index: 1, base: 900, invoiced: 300, remaining: 600 },
        ]),
    };
    const whereIn = jest.fn(() => ({
      select: jest
        .fn()
        .mockResolvedValue([
          { discount: 40, discountType: 'amount', adjustment: 0 },
        ]),
    }));
    const saleInvoiceModel = () => ({ query: jest.fn(() => ({ whereIn })) });
    const service = new ProgressInvoicingService(
      links as any,
      {} as any,
      saleInvoiceModel as any,
      primaryDimensionsFor().service,
      {
        resolve: async () => '1.000000000',
        baseCurrency: async () => 'USD',
      } as any,
    );
    return { service, whereIn };
  };
  const pending = (discount: number): PendingProgressInvoice => ({
    estimateId: 7,
    percentage: null,
    lines: [{ estimateEntryIndex: 1, invoiceEntryIndex: 1, amount: 600 }],
    documentAmounts: { discount, discountType: 'amount' },
    consumed: false,
  });

  it('rejects an invoice whose discount share was computed from a stale read', async () => {
    const { service, whereIn } = make();
    // Computed before invoice #11 committed: 600 / 900 x 100, not the remainder.
    await expect(
      pendingProgressStore.run(pending(66.67), () =>
        service.lockPendingEstimate(trx),
      ),
    ).rejects.toMatchObject({
      errorType: ERRORS.PROGRESS_INVOICE_STALE,
    });
    expect(whereIn).toHaveBeenCalledWith('id', [11]);
  });

  it('accepts an invoice whose discount share matches the locked read', async () => {
    const { service } = make();
    await expect(
      pendingProgressStore.run(pending(60), () =>
        service.lockPendingEstimate(trx),
      ),
    ).resolves.toBe(true);
  });
});

/**
 * Evenbooks M8-FX R15: a progress invoice from a foreign estimate takes the
 * rate at the invoice date (R13), not the estimate's rate.
 */
describe('ProgressInvoicingService invoice rate (R15)', () => {
  const make = () => {
    const resolve = jest.fn(async (ccy: string, date: string) =>
      ccy === 'USD'
        ? '1.000000000'
        : date >= '2026-12-01'
          ? '1.250000000'
          : '1.100000000',
    );
    const service = new ProgressInvoicingService(
      {} as any,
      {} as any,
      (() => ({})) as any,
      primaryDimensionsFor().service,
      { resolve, baseCurrency: async () => 'USD' } as any,
    );
    return { service, resolve };
  };
  const estimate = { currencyCode: 'EUR', exchangeRate: 1.1 };

  it('re-resolves at the invoice date', async () => {
    const { service, resolve } = make();
    await expect(
      service.invoiceExchangeRate(
        estimate as any,
        {
          invoiceDate: '2026-12-15',
        } as any,
      ),
    ).resolves.toBe(1.25);
    expect(resolve).toHaveBeenCalledWith('EUR', '2026-12-15');
  });

  it('an exchange rate in the request wins', async () => {
    const { service, resolve } = make();
    await expect(
      service.invoiceExchangeRate(
        estimate as any,
        {
          invoiceDate: '2026-12-15',
          exchangeRate: 1.3,
        } as any,
      ),
    ).resolves.toBe(1.3);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('an entered rate is parsed exactly; a malformed or non-positive one is refused', async () => {
    const { service } = make();
    await expect(
      service.invoiceExchangeRate(
        estimate as any,
        {
          invoiceDate: '2026-12-15',
          exchangeRate: '1.234567891',
        } as any,
      ),
    ).resolves.toBe(1.234567891);
    for (const bad of ['abc', '-1', '0', '1.0000000001']) {
      await expect(
        service.invoiceExchangeRate(
          estimate as any,
          {
            invoiceDate: '2026-12-15',
            exchangeRate: bad,
          } as any,
        ),
      ).rejects.toMatchObject({ errorType: 'INVALID_EXCHANGE_RATE' });
    }
  });

  it('a home-currency estimate refuses an entered rate other than 1', async () => {
    const { service } = make();
    await expect(
      service.invoiceExchangeRate(
        { currencyCode: 'USD' } as any,
        {
          invoiceDate: '2026-12-15',
          exchangeRate: 1.3,
        } as any,
      ),
    ).rejects.toMatchObject({ errorType: 'INVALID_EXCHANGE_RATE' });
    await expect(
      service.invoiceExchangeRate(
        { currencyCode: null } as any,
        {
          invoiceDate: '2026-12-15',
          exchangeRate: 1,
        } as any,
      ),
    ).resolves.toBe(1);
  });

  it('a home-currency estimate stays at 1', async () => {
    const { service } = make();
    await expect(
      service.invoiceExchangeRate(
        { currencyCode: 'USD', exchangeRate: 1 } as any,
        { invoiceDate: '2026-12-15' } as any,
      ),
    ).resolves.toBe(1);
  });
});
