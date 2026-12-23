import { describe, expect, it } from 'vitest';
import { AUDIT_PAGE_SIZE, defaultAuditQuery, pageCount, userLabel } from './audit-log-model';

describe('defaultAuditQuery', () => {
  it('starts 29 days back and sends no end date, so events late in the day still show', () => {
    // The engine ends a `to` date at end of day in server time, which can fall before the user's evening.
    const q = defaultAuditQuery(new Date(2026, 11, 14, 23, 30));
    expect(q).toEqual({ page: 1, pageSize: AUDIT_PAGE_SIZE, from: '2026-11-15' });
    expect('to' in q).toBe(false);
  });
});

describe('userLabel', () => {
  it('never calls a removed person the system', () => {
    expect(userLabel({ userId: 5, userName: 'Robin Ash', userEmail: '' })).toBe('Robin Ash');
    expect(userLabel({ userId: 5, userName: '', userEmail: '' })).toBe('Former or removed user');
    expect(userLabel({ userId: null, userName: '', userEmail: '' })).toBe('System');
  });
});

describe('pageCount', () => {
  it('stops at the last page the engine returns', () => {
    expect(pageCount(20, 0)).toBe(1);
    expect(pageCount(20, 21)).toBe(2);
    expect(pageCount(20, 50_000)).toBe(500);
  });
});
