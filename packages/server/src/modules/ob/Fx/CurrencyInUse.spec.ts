import { DeleteCurrencyService } from '@/modules/Currencies/commands/DeleteCurrency.service';
import { assertCurrencyNotInUse, isFxFeedConfigured } from './currency-in-use';

/** A model whose `.first()` answers with the given row. */
const modelWith = (row: unknown) => () => ({
  query: () => {
    const b: any = {
      where: () => b,
      select: () => b,
      first: async () => row,
    };
    return b;
  },
});

const service = (contact: unknown, account: unknown, deleted: string[]) => {
  const currency = () => ({
    query: () => {
      const b: any = {
        findOne: () => b,
        throwIfNotFound: async () => ({ currencyCode: 'EUR' }),
        where: (_c: string, code: string) => {
          b.code = code;
          return b;
        },
        delete: async () => {
          deleted.push(b.code);
          return 1;
        },
      };
      return b;
    },
  });
  return new DeleteCurrencyService(
    currency as any,
    { getTenant: async () => ({ metadata: { baseCurrency: 'USD' } }) } as any,
    modelWith(contact) as any,
    modelWith(account) as any,
  );
};

describe('Deleting a currency (M8-FX)', () => {
  it('refuses a currency used by a customer or vendor', async () => {
    const deleted: string[] = [];
    await expect(
      service({ id: 3 }, undefined, deleted).deleteCurrency('EUR'),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_IN_USE',
      message: expect.stringContaining('customers or vendors'),
    });
    expect(deleted).toEqual([]);
  });

  it('refuses a currency used by an account', async () => {
    await expect(
      assertCurrencyNotInUse(
        modelWith(undefined) as any,
        modelWith({ id: 9 }) as any,
        'EUR',
      ),
    ).rejects.toMatchObject({
      errorType: 'CURRENCY_IN_USE',
      httpStatus: 400,
      payload: { currencyCode: 'EUR', usedBy: ['accounts'] },
    });
  });

  it('refuses the home currency', async () => {
    await expect(
      service(undefined, undefined, []).deleteCurrency('USD'),
    ).rejects.toMatchObject({ errorType: 'CANNOT_DELETE_BASE_CURRENCY' });
  });

  it('deletes an unused currency', async () => {
    const deleted: string[] = [];
    await expect(
      service(undefined, undefined, deleted).deleteCurrency('EUR'),
    ).resolves.toBeUndefined();
    expect(deleted).toEqual(['EUR']);
  });
});

describe('FX feed status', () => {
  it('is configured only when an Open Exchange Rates app id is set', () => {
    expect(isFxFeedConfigured({})).toBe(false);
    expect(isFxFeedConfigured({ OPEN_EXCHANGE_RATE_APP_ID: '  ' })).toBe(false);
    expect(isFxFeedConfigured({ OPEN_EXCHANGE_RATE_APP_ID: 'abc' })).toBe(true);
  });
});
