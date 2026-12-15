import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { ObFxRatesController } from './Fx.controller';

/**
 * Evenbooks M8-FX slice 3: GET /api/ob/fx/rates/resolve?currency_code&date
 * pre-fills a form's rate: the latest stored rate on or before the date.
 */
const rows = [
  { currencyCode: 'EUR', date: '2026-01-10', rate: '1.100000000' },
  { currencyCode: 'EUR', date: '2026-01-20', rate: '1.120000000' },
];
const rateTable = () => ({
  query: () => {
    const filters: Array<(r: any) => boolean> = [];
    const b: any = {
      where: (col: string, op: any, val?: any) => {
        if (val === undefined) filters.push((r) => r[col] === op);
        else filters.push((r) => r[col] <= val);
        return b;
      },
      orderBy: () => b,
      first: async () =>
        rows
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b2) => b2.date.localeCompare(a.date))[0],
    };
    return b;
  },
});
const controller = () =>
  new ObFxRatesController(
    {} as any,
    new ExchangeRateResolver(
      rateTable as any,
      { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    ),
  );

describe('GET ob/fx/rates/resolve', () => {
  it('returns the latest rate on or before the date, with its date', async () => {
    await expect(
      controller().resolve({ currency_code: 'eur', date: '2026-01-15' }),
    ).resolves.toEqual({
      currency_code: 'EUR',
      date: '2026-01-15',
      rate: '1.100000000',
      rate_date: '2026-01-10',
    });
  });

  it('home currency is rate 1 (no stored row)', async () => {
    await expect(
      controller().resolve({ currencyCode: 'USD', date: '2026-01-15' }),
    ).resolves.toEqual({
      currency_code: 'USD',
      date: '2026-01-15',
      rate: '1.000000000',
      rate_date: null,
    });
  });

  it('none stored on or before the date: EXCHANGE_RATE_REQUIRED (400)', async () => {
    await expect(
      controller().resolve({ currency_code: 'EUR', date: '2026-01-01' }),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
    await expect(
      controller().resolve({ currency_code: 'GBP', date: '2026-01-15' }),
    ).rejects.toMatchObject({ errorType: 'EXCHANGE_RATE_REQUIRED' });
  });

  it('a missing or malformed currency code is refused', async () => {
    await expect(
      controller().resolve({ date: '2026-01-15' }),
    ).rejects.toMatchObject({ errorType: 'CURRENCY_NOT_FOUND' });
  });
});
