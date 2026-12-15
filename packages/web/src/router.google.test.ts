import { afterEach, describe, expect, it } from 'vitest';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';
import { router } from './router';

describe('G37 routes', () => {
  afterEach(() => setSession(null));

  it('sends the classic /preferences/security to the web Security page, keeping the query', async () => {
    setSession(DEMO_SESSION);
    await router.navigate({ href: '/preferences/security?webauthn_reauth=proof-1' });
    expect(router.state.location.pathname).toBe('/account/security');
    expect(router.state.location.searchStr).toBe('?webauthn_reauth=proof-1');
  });
});
