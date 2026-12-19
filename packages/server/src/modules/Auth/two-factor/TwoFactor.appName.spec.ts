import { TwoFactorService } from './TwoFactor.service';

describe('TwoFactorService.startSetup program name', () => {
  const build = (
    appName: { current: string | null } | null,
    configIssuer: string | null = 'Configured',
  ) => {
    const model: any = {
      query: jest.fn(() => ({
        findById: jest.fn().mockResolvedValue({ userId: 7, isEnabled: false }),
        patch: jest.fn(() => ({ where: jest.fn().mockResolvedValue(1) })),
        insert: jest.fn().mockResolvedValue({}),
      })),
    };
    const users: any = {
      query: () => ({
        findById: jest.fn().mockResolvedValue({ id: 7, email: 'a@b.test' }),
      }),
    };
    const config: any = { get: jest.fn(() => configIssuer ?? undefined) };
    const crypto: any = { encrypt: (s: string) => `enc:${s}` };
    const names = appName
      ? ({ getCustom: jest.fn(async () => appName.current) } as any)
      : undefined;
    return new TwoFactorService(
      model,
      {} as any,
      users,
      crypto,
      config,
      undefined,
      undefined,
      undefined,
      undefined,
      names,
    );
  };

  const issuerOf = (url: string) => new URL(url).searchParams.get('issuer');
  const labelOf = (url: string) =>
    decodeURIComponent(url.replace('otpauth://totp/', '').split('?')[0]);

  it('reads the admin name per request, not at startup', async () => {
    const name = { current: 'Old Name' as string | null };
    const service = build(name);

    const first = await service.startSetup(7);
    expect(issuerOf(first.otpauthUrl)).toBe('Old Name');

    name.current = 'Acme Books & Co';
    const second = await service.startSetup(7);
    expect(issuerOf(second.otpauthUrl)).toBe('Acme Books & Co');
    expect(labelOf(second.otpauthUrl)).toBe('Acme Books & Co:a@b.test');
    expect(second.otpauthUrl).toContain(
      'otpauth://totp/Acme%20Books%20%26%20Co:a%40b.test?',
    );
    expect(second.otpauthUrl).toContain('issuer=Acme%20Books%20%26%20Co&');
    expect(second.otpauthUrl).not.toContain('Old');
  });

  it('the admin setting wins over the config value', async () => {
    const service = build({ current: 'Admin Name' }, 'Configured');
    const { otpauthUrl } = await service.startSetup(7);
    expect(issuerOf(otpauthUrl)).toBe('Admin Name');
    expect(labelOf(otpauthUrl)).toMatch(/^Admin Name:/);
  });

  it('uses the config value when no admin name is set, then the default', async () => {
    const reset = build({ current: null }, 'Configured');
    expect(issuerOf((await reset.startSetup(7)).otpauthUrl)).toBe('Configured');
    const fallback = build({ current: null }, null);
    expect(issuerOf((await fallback.startSetup(7)).otpauthUrl)).toBe(
      'Evenbooks',
    );
  });
});
