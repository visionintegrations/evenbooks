import { FxPaymentsService } from './FxPayments.service';
import { FxRequestCheckService } from './FxRequestCheck.service';

/**
 * Evenbooks M8-FX slice 3 review: the gain/loss preview resolves the rate the
 * same way the save does. Editing payment 7 without a rate keeps its stored
 * rate (1.3); a new payment takes the date's rate (1.2).
 */
const contacts = () => ({
  query: () => {
    const b: any = {
      findById: () => b,
      select: () => b,
      then: (resolve: any) => resolve({ id: 2, currencyCode: 'EUR' }),
    };
    return b;
  },
});

const knex = () => (table: string) => ({
  where: (_c: string, id: number) => ({
    first: async () =>
      table === 'payment_receives' && id === 7
        ? {
            customer_id: 2,
            payment_date: '2026-12-01',
            exchange_rate: '1.300000000',
          }
        : undefined,
  }),
});

const setup = () => {
  const resolver = {
    baseCurrency: async () => 'USD',
    resolve: async () => '1.200000000',
  };
  const check = new FxRequestCheckService(
    resolver as any,
    {} as any,
    contacts as any,
    contacts as any,
    knex as any,
  );
  return new FxPaymentsService(
    resolver as any,
    check,
    (() => ({})) as any,
    (() => ({})) as any,
    contacts as any,
    knex as any,
  );
};

const body = { customer_id: 2, payment_date: '2026-12-01', entries: [] };

describe('M8-FX payment preview uses the save rate', () => {
  it('editing a payment without a rate previews at its stored rate', async () => {
    const out = await setup().preview('receive', body, 7);
    expect(out.exchange_rate).toBe(1.3);
  });

  it('a new payment without a rate previews at the date rate', async () => {
    const out = await setup().preview('receive', body, null);
    expect(out.exchange_rate).toBe(1.2);
  });
});
