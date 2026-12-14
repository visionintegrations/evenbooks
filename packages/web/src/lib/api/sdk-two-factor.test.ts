import type { ApiFetcher } from '../../../../../shared/sdk-ts/src/fetch-utils';
import { deleteWebAuthnCredential, disableTwoFactor } from '../../../../../shared/sdk-ts/src/two-factor';

// The engine answers in snake_case and the classic webapp fetcher does not
// transform keys, so the SDK must map the fresh session token itself.
function fakeFetcher(data: unknown) {
  const calls: unknown[] = [];
  const fetcher = {
    path: () => ({
      method: () => ({
        create: () => async (body: unknown) => {
          calls.push(body);
          return { data };
        },
      }),
    }),
  } as unknown as ApiFetcher;
  return { fetcher, calls };
}

describe('sdk two-factor token mapping', () => {
  it('maps access_token from deleting a passkey', async () => {
    const { fetcher, calls } = fakeFetcher({ access_token: 'fresh' });
    const result = await deleteWebAuthnCredential(fetcher, 7, {
      password: 'pw',
    } as never);
    expect(result).toEqual({ accessToken: 'fresh' });
    expect(calls[0]).toEqual({ id: 7, password: 'pw' });
  });

  it('accepts an already camelCased accessToken', async () => {
    const { fetcher } = fakeFetcher({ accessToken: 'camel' });
    const result = await deleteWebAuthnCredential(fetcher, 1, {} as never);
    expect(result.accessToken).toBe('camel');
  });

  it('returns no token when the engine sends none', async () => {
    const { fetcher } = fakeFetcher(undefined);
    const result = await deleteWebAuthnCredential(fetcher, 1, {} as never);
    expect(result.accessToken).toBeUndefined();
  });

  it('maps access_token from turning two-step off', async () => {
    const { fetcher } = fakeFetcher({ access_token: 'off' });
    const result = await disableTwoFactor(fetcher, {} as never);
    expect(result.accessToken).toBe('off');
  });
});
