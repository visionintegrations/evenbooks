import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubEngine } from '@/test/stub-engine';
import { signin } from './signin';

describe('password sign-in refusals', () => {
  afterEach(() => vi.unstubAllGlobals());

  const refusal = (body: unknown, status = 401) => {
    stubEngine(() => ({ status, body }));
    return signin('a@example.test', 'secret').catch((e: Error) => e.message);
  };

  it('says so when the account has no active company', async () => {
    expect(await refusal({ message: 'x', errors: [{ type: 'ORGANIZATION.INACTIVE' }] })).toBe(
      'Your account has no active company. Ask your administrator for help.',
    );
  });

  it('does not tell a wrong password from an unknown email', async () => {
    expect(await refusal({ statusCode: 401, message: 'Unauthorized' })).toBe(
      'The email or password is not correct.',
    );
    expect(await refusal({ errors: [{ type: 'INVALID_DETAILS' }] }, 400)).toBe(
      'The email or password is not correct.',
    );
  });
});
