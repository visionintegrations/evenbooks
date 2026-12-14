import { companyRole, outranks } from './member-rank';

describe('member-rank', () => {
  it('the owner outranks a member, not the other way round', () => {
    expect(outranks('owner', 'member')).toBe(true);
    expect(outranks('member', 'owner')).toBe(false);
  });

  it('equal ranks do not outrank each other', () => {
    expect(outranks('owner', 'owner')).toBe(false);
    expect(outranks('member', 'member')).toBe(false);
  });

  it('a missing role counts as member', () => {
    expect(outranks(undefined, undefined)).toBe(false);
    expect(outranks('owner', undefined)).toBe(true);
    expect(outranks(undefined, 'owner')).toBe(false);
    expect(outranks(null, 'member')).toBe(false);
  });

  it('companyRole reads user_tenants for that company', async () => {
    const findOne = jest.fn().mockResolvedValue({ role: 'owner' });
    const model = { query: () => ({ findOne }) };
    await expect(companyRole(7, 3, model)).resolves.toBe('owner');
    expect(findOne).toHaveBeenCalledWith({ userId: 7, tenantId: 3 });
  });

  it('companyRole is undefined without a system user or a membership', async () => {
    const findOne = jest.fn().mockResolvedValue(undefined);
    const model = { query: () => ({ findOne }) };
    await expect(companyRole(null, 3, model)).resolves.toBeUndefined();
    expect(findOne).not.toHaveBeenCalled();
    await expect(companyRole(9, 3, model)).resolves.toBeUndefined();
  });
});
