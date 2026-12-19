import { GetAuthMetaService } from './GetAuthMeta.service';

const build = (appName: () => Promise<string>) =>
  new GetAuthMetaService(
    { get: () => false } as any,
    {
      getState: async () => ({
        state: 'open',
        setting: 'open',
        hasExceptions: false,
      }),
    } as any,
    { get: appName } as any,
  );

describe('auth meta', () => {
  it('carries the program name, for pages shown before sign-in', async () => {
    const meta = await build(async () => 'Acme Books').getAuthMeta();
    expect(meta.appName).toBe('Acme Books');
  });

  it('carries the default name that the name service falls back to', async () => {
    const meta = await build(async () => 'Evenbooks').getAuthMeta();
    expect(meta.appName).toBe('Evenbooks');
  });
});
