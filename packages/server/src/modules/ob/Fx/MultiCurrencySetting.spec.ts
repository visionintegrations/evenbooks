import { FxSettingsService } from './FxSettings.service';
import { FxRequestCheckService } from './FxRequestCheck.service';

const store = () => {
  const data = new Map<string, unknown>();
  return {
    get: ({ group, key }) => data.get(`${group}.${key}`),
    set: ({ group, key, value }) => data.set(`${group}.${key}`, value),
    save: async () => undefined,
  };
};

/** A model whose `.first()` answers with the given row (foreign contact/account present or not). */
const modelWith = (row: unknown) => () => ({
  query: () => {
    const b: any = {
      whereNotNull: () => b,
      whereNot: () => b,
      select: () => b,
      first: async () => row,
    };
    return b;
  },
});

const build = (foreignContact: unknown = undefined) => {
  const s = store();
  const settings = new FxSettingsService(
    (async () => s) as any,
    { getTenantMetadata: async () => ({ baseCurrency: 'USD' }) } as any,
    modelWith(foreignContact) as any,
    modelWith(undefined) as any,
  );
  const check = new FxRequestCheckService(
    { baseCurrency: async () => 'USD' } as any,
    settings,
    modelWith(undefined) as any,
    modelWith(undefined) as any,
    (() => () => {
      throw new Error('no document lookup expected');
    }) as any,
  );
  return { settings, check };
};

describe('Multi-currency switch (R6)', () => {
  const feedKey = process.env.OPEN_EXCHANGE_RATE_APP_ID;
  beforeEach(() => delete process.env.OPEN_EXCHANGE_RATE_APP_ID);
  afterAll(() => {
    if (feedKey !== undefined) process.env.OPEN_EXCHANGE_RATE_APP_ID = feedKey;
  });

  it('is off for a new company', async () => {
    await expect(build().settings.get()).resolves.toEqual({
      enabled: false,
      baseCurrency: 'USD',
      inUse: false,
      feedConfigured: false,
    });
  });

  it('rejects a foreign customer, vendor or account while off', async () => {
    const { check } = build();
    for (const kind of ['contact', 'account'] as const) {
      await expect(
        check.apply({ kind }, { currencyCode: 'EUR' }),
      ).rejects.toMatchObject({
        errorType: 'MULTI_CURRENCY_DISABLED',
      });
    }
    await expect(
      check.apply({ kind: 'contact' }, { currency_code: 'USD' }),
    ).resolves.toBeUndefined();
  });

  it('accepts foreign contacts once on', async () => {
    const { settings, check } = build();
    await expect(settings.enable()).resolves.toMatchObject({ enabled: true });
    await expect(
      check.apply({ kind: 'contact' }, { currencyCode: 'EUR' }),
    ).resolves.toBeUndefined();
  });

  it('cannot be turned off once a foreign contact or account exists', async () => {
    const { settings } = build({ id: 7 });
    await settings.enable();
    await expect(settings.disable()).rejects.toMatchObject({
      errorType: 'MULTI_CURRENCY_IN_USE',
    });
    await expect(settings.get()).resolves.toMatchObject({
      enabled: true,
      inUse: true,
    });
  });

  it('can be turned off while nothing foreign exists', async () => {
    const { settings } = build();
    await settings.enable();
    await expect(settings.disable()).resolves.toMatchObject({ enabled: false });
  });
});
