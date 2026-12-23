import { UnauthorizedException } from '@nestjs/common';
import { CLS_REQ } from 'nestjs-cls';
import { PaymentLinkAccessService } from './PaymentLinkAccess.service';

const OWNER = 'org-that-owns-the-link';
const PRIVATE = { publicity: 'private', expiryAt: null as any };
const NOT_SHARED = { errorType: 'PAYMENT_LINK_NOT_SHARED' };

const setup = (authorization?: string) => {
  // The header names the company of the link in every case.
  const store = new Map<any, any>([
    [CLS_REQ, { headers: { authorization, 'organization-id': OWNER } }],
    ['organizationId', OWNER],
  ]);
  const cls = { get: (key: any) => store.get(key) };
  const sessions = { authorize: jest.fn().mockResolvedValue({ userId: 1 }) };
  const apiKeys = {
    authorize: jest.fn(async (key: string) => {
      if (key === 'bc_bad') return false;
      store.set('organizationId', key === 'bc_other' ? 'other' : OWNER);
      store.set('userId', key === 'bc_deactivated' ? 2 : 1);
      return true;
    }),
  };
  const service = new PaymentLinkAccessService(
    cls as any,
    sessions as any,
    apiKeys as any,
    { isInactiveIn: async (userId: number) => userId === 2 } as any,
  );
  return { service, sessions, apiKeys };
};

describe('PaymentLinkAccessService', () => {
  it('opens a shared link to anyone, without reading the session', async () => {
    const { service, sessions } = setup('Bearer token');
    const link = { publicity: 'public', expiryAt: null as any };
    await expect(service.assertAccessible(link, OWNER)).resolves.toBe(
      undefined,
    );
    expect(sessions.authorize).not.toHaveBeenCalled();
  });

  it('needs more than the name of the company for any other link', async () => {
    for (const authorization of [undefined, '', 'Bearer ', 'Basic abc']) {
      const { service } = setup(authorization);
      await expect(
        service.assertAccessible(PRIVATE, OWNER),
      ).rejects.toMatchObject(NOT_SHARED);
    }
  });

  it('opens it to a session of a member only', async () => {
    const { service, sessions } = setup('Bearer token');
    await service.assertAccessible(PRIVATE, OWNER);
    expect(sessions.authorize).toHaveBeenCalledWith('token', OWNER);

    const expired = Object.assign(new Error(), { name: 'TokenExpiredError' });
    for (const error of [new UnauthorizedException(), expired]) {
      sessions.authorize.mockRejectedValueOnce(error);
      await expect(
        service.assertAccessible(PRIVATE, OWNER),
      ).rejects.toMatchObject(NOT_SHARED);
    }
  });

  it('opens it to an API key of the company only', async () => {
    await setup('Bearer bc_owner').service.assertAccessible(PRIVATE, OWNER);
    for (const key of ['bc_bad', 'bc_other', 'bc_deactivated']) {
      await expect(
        setup(`Bearer ${key}`).service.assertAccessible(PRIVATE, OWNER),
      ).rejects.toMatchObject(NOT_SHARED);
    }
  });

  it('does not hide a failure to check', async () => {
    const { service, sessions } = setup('Bearer token');
    sessions.authorize.mockRejectedValue(new Error('no database'));
    await expect(service.assertAccessible(PRIVATE, OWNER)).rejects.toThrow(
      'no database',
    );
  });
});
