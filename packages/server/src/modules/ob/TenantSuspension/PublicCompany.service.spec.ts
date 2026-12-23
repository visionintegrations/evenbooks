import { SocketGateway } from '@/modules/Socket/Socket.gateway';
import { PublicCompanyService } from './PublicCompany.service';

describe('entering a company from a public link', () => {
  const build = (findSuspendedIds: () => Promise<Set<number>>) => {
    const set = jest.fn();
    const service = new PublicCompanyService(
      { set } as any,
      { findSuspendedIds } as any,
    );
    const enter = (tenant: any) =>
      service.enter(tenant, () => new Error('not found'));
    return { set, enter };
  };
  const tenant = { id: 1, organizationId: 'org-1' };

  it('switches to a company that is not suspended', async () => {
    const { set, enter } = build(async () => new Set());
    await enter(tenant);
    expect(set.mock.calls).toEqual([['organizationId', 'org-1']]);
  });

  it('answers the same for a suspended and a missing company', async () => {
    const { set, enter } = build(async () => new Set([1]));
    await expect(enter(tenant)).rejects.toThrow('not found');
    await expect(enter(null)).rejects.toThrow('not found');
    expect(set).not.toHaveBeenCalled();
  });

  it('refuses when the suspension cannot be read', async () => {
    const { set, enter } = build(async () => {
      throw new Error('unavailable');
    });
    await expect(enter(tenant)).rejects.toThrow('unavailable');
    expect(set).not.toHaveBeenCalled();
  });
});

describe('a dashboard that connects during a suspend', () => {
  const connect = async (
    isSuspended: () => Promise<boolean>,
    loginActive = true,
  ) => {
    const client: any = {
      id: 's',
      data: { tenantId: 1, userId: 5, expiresAt: Date.now() },
      conn: { close: jest.fn() },
      once: jest.fn((_event, stop) => stop()),
      disconnect: jest.fn(),
    };
    const isLoginActive = async () => loginActive;
    const auth = { isSuspended, isLoginActive } as any;
    new SocketGateway(auth).handleConnection(client);
    await new Promise((resolve) => setImmediate(resolve));
    return client;
  };

  it('is dropped', async () => {
    const client = await connect(async () => true);
    expect(client.disconnect).toHaveBeenCalledWith(true);
    const open = await connect(async () => false);
    expect(open.disconnect).not.toHaveBeenCalled();
    expect(open.conn.close).not.toHaveBeenCalled();
  });

  it('is dropped when the login was deactivated meanwhile', async () => {
    const client = await connect(async () => false, false);
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('has to connect again when the suspension cannot be read', async () => {
    const client = await connect(() => Promise.reject(new Error('gone')));
    expect(client.conn.close).toHaveBeenCalled();
  });
});
