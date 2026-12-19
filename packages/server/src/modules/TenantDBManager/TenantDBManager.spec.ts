import { TenantDBManager } from './TenantDBManager';

describe('whether a database is missing', () => {
  const ask = (raw: jest.Mock) =>
    new TenantDBManager(
      { get: () => 'tenant_' } as any,
      {} as any,
      {} as any,
      { raw } as any,
    ).isDatabaseMissing({ organizationId: 'a-b' });
  const failure = (code: string, errno?: number) =>
    Object.assign(new Error(code), { code, errno });

  it('is no when the server describes it', async () => {
    const raw = jest.fn(async () => [[{}]]);
    expect(await ask(raw)).toBe(false);
    expect(raw).toHaveBeenCalledWith('SHOW CREATE DATABASE tenant_ab');
  });

  it('is yes when the server does not know it', async () => {
    const raw = jest.fn().mockRejectedValue(failure('ER_BAD_DB_ERROR', 1049));
    expect(await ask(raw)).toBe(true);
  });

  it.each([
    ['the connection', failure('ECONNREFUSED', -111)],
    ['the rights', failure('ER_DBACCESS_DENIED_ERROR', 1044)],
    ['the pool', failure('KnexTimeoutError')],
  ])('is not answered after a failure of %s', async (_name, error) => {
    await expect(ask(jest.fn().mockRejectedValue(error))).rejects.toBe(error);
  });
});
