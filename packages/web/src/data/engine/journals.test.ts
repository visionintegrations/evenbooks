import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { listJournals } from './journals';

describe('listing journal entries', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  const raw = (id: number, extra: object = {}) => ({
    id,
    journal_number: String(id),
    date: '2026-03-01',
    amount: 10,
    published_at: '2026-03-01 10:00:00',
    ...extra,
  });

  it('reads every page in journal no. order, newest first, and marks drafts', async () => {
    const calls = stubEngine((req) => {
      const page = Number(new URL(req.url).searchParams.get('page'));
      const data =
        page === 1
          ? Array.from({ length: 1000 }, (_, i) => raw(i + 1))
          : [raw(1001, { date: '2026-04-01', published_at: null })];
      return { body: { data, pagination: { total: 1001 } } };
    });
    const rows = await listJournals();
    expect(rows).toHaveLength(1001);
    expect(rows[0]).toMatchObject({ id: '1001', published: false, total: 1000 });
    expect(rows[1]!.published).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.search).toContain('column_sort_by=journal_number');
  });

  it('puts the higher journal no. first within a day, comparing numbers as numbers', async () => {
    stubEngine(() => ({
      body: { data: [raw(1089), raw(1269), raw(999)], pagination: { total: 3 } },
    }));
    expect((await listJournals()).map((j) => j.journalNo)).toEqual(['1269', '1089', '999']);
  });
});
