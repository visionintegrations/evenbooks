import { describe, expect, it } from 'vitest';
import { AUDIT_PAGE_SIZE, defaultAuditQuery } from './audit-log-model';

describe('defaultAuditQuery', () => {
  it('starts 29 days back and sends no end date, so events late in the day still show', () => {
    // The engine ends a `to` date at end of day in server time, which can fall before the user's evening.
    const q = defaultAuditQuery(new Date(2026, 11, 14, 23, 30));
    expect(q).toEqual({ page: 1, pageSize: AUDIT_PAGE_SIZE, from: '2026-11-15' });
    expect('to' in q).toBe(false);
  });
});
