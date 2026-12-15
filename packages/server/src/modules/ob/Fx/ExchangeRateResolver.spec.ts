import {
  ExchangeRateResolver,
  HOME_RATE,
} from './ExchangeRateResolver.service';

/** A fake rate table answering the resolver's query (currency, date <= D, newest first). */
const rateTable = (
  rows: Array<{ currencyCode: string; date: string; rate: string }>,
) => {
  const query = () => {
    const filters: Array<(r: any) => boolean> = [];
    const builder: any = {
      where: (col: string, op: any, val?: any) => {
        if (val === undefined) filters.push((r) => r[col] === op);
        else filters.push((r) => r[col] <= val);
        return builder;
      },
      orderBy: () => builder,
      first: async () =>
        rows
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b) => b.date.localeCompare(a.date))[0],
    };
    return builder;
  };
  return () => ({ query });
};

const resolver = (rows: any[]) =>
  new ExchangeRateResolver(
    rateTable(rows) as any,
    { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
  );

describe('ExchangeRateResolver (R5)', () => {
  const rows = [
    { currencyCode: 'EUR', date: '2026-01-01', rate: '1.080000000' },
    { currencyCode: 'EUR', date: '2026-01-10', rate: '1.100000000' },
    { currencyCode: 'EUR', date: '2026-01-20', rate: '1.120000000' },
  ];

  it('takes the latest stored rate on or before the document date', async () => {
    await expect(resolver(rows).resolve('EUR', '2026-01-15')).resolves.toBe(
      '1.100000000',
    );
    await expect(resolver(rows).resolve('EUR', '2026-01-10')).resolves.toBe(
      '1.100000000',
    );
    await expect(resolver(rows).resolve('EUR', '2026-02-01')).resolves.toBe(
      '1.120000000',
    );
  });

  it('no rate on or before the date: EXCHANGE_RATE_REQUIRED, never 1', async () => {
    await expect(
      resolver(rows).resolve('EUR', '2025-12-31'),
    ).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_REQUIRED',
    });
    await expect(
      resolver(rows).resolve('GBP', '2026-01-15'),
    ).rejects.toMatchObject({
      errorType: 'EXCHANGE_RATE_REQUIRED',
    });
  });

  it('home-currency documents are always rate 1', async () => {
    await expect(resolver(rows).resolve('USD', '2026-01-15')).resolves.toBe(
      HOME_RATE,
    );
  });
});
