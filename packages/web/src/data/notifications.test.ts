import { afterEach, describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { setSession } from '@/lib/auth/session';
import { q } from './queries';

describe('notifications (the bell)', () => {
  afterEach(() => setSession(null));

  it('a real company has none: no sample notifications are invented', async () => {
    setSession({ mode: 'api', token: 't', organizationId: 'o', email: 'a@example.test' });
    expect(await new QueryClient().fetchQuery(q.notifications())).toEqual([]);
  });

  it('sample mode keeps its sample notifications', async () => {
    setSession({ mode: 'demo', token: '', organizationId: 'demo', email: 'd@example.test' });
    expect((await new QueryClient().fetchQuery(q.notifications())).length).toBeGreaterThan(0);
  });
});
