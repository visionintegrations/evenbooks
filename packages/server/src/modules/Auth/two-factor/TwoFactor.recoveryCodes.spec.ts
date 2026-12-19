import { TwoFactorService } from './TwoFactor.service';

describe('TwoFactorService.hasRecoveryCodes', () => {
  const build = (count: number | string | undefined) => {
    const queries: any[] = [];
    const recoveryCodeModel = {
      query: jest.fn((trx?: unknown) => {
        const q: any = { trx };
        q.where = jest.fn().mockReturnValue(q);
        q.whereNull = jest.fn().mockReturnValue(q);
        q.count = jest.fn().mockReturnValue(q);
        q.first = jest
          .fn()
          .mockResolvedValue(count === undefined ? undefined : { count });
        queries.push(q);
        return q;
      }),
    } as any;
    const service = new TwoFactorService(
      {} as any,
      recoveryCodeModel,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, recoveryCodeModel, queries };
  };

  it('runs its query on the transaction it was given', async () => {
    const { service, recoveryCodeModel } = build(2);
    const trx = { id: 'trx' } as any;

    await expect(service.hasRecoveryCodes(7, trx)).resolves.toBe(true);

    expect(recoveryCodeModel.query).toHaveBeenCalledTimes(1);
    expect(recoveryCodeModel.query).toHaveBeenCalledWith(trx);
  });

  it('counts only the unused codes of that user', async () => {
    const { service, queries } = build(1);
    await service.hasRecoveryCodes(7, { id: 'trx' } as any);
    expect(queries[0].where).toHaveBeenCalledWith('userId', 7);
    expect(queries[0].whereNull).toHaveBeenCalledWith('usedAt');
  });

  it('is false for zero, a zero string or no row', async () => {
    const trx = {} as any;
    await expect(build(0).service.hasRecoveryCodes(7, trx)).resolves.toBe(
      false,
    );
    await expect(build('0').service.hasRecoveryCodes(7, trx)).resolves.toBe(
      false,
    );
    await expect(
      build(undefined).service.hasRecoveryCodes(7, trx),
    ).resolves.toBe(false);
  });
});
