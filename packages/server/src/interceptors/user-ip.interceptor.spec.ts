import { of } from 'rxjs';
import { UserIpInterceptor } from './user-ip.interceptor';

const ipOf = (request: Record<string, unknown>) => {
  const cls = { set: jest.fn() };
  new UserIpInterceptor(cls as any).intercept(
    { switchToHttp: () => ({ getRequest: () => request }) } as any,
    { handle: () => of(null) },
  );
  expect(cls.set).toHaveBeenCalledTimes(1);
  return cls.set.mock.calls[0];
};

describe('UserIpInterceptor', () => {
  it('uses the client address, which honours the trusted proxy setting', () => {
    expect(
      ipOf({ ip: '203.0.113.7', socket: { remoteAddress: '10.0.0.2' } }),
    ).toEqual(['ip', '203.0.113.7']);
  });

  it('falls back to the socket address, then to null', () => {
    expect(ipOf({ socket: { remoteAddress: '10.0.0.2' } })).toEqual([
      'ip',
      '10.0.0.2',
    ]);
    expect(ipOf({})).toEqual(['ip', null]);
  });
});
