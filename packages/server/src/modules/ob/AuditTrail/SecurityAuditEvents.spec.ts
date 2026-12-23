import { readFileSync } from 'fs';
import { join } from 'path';
import {
  AuditLogKey,
  SECURITY_AUDIT_EVENTS,
  matchingSecurityEvents,
  mergeNewestFirst,
  securityEventUserId,
  tenantUserIdOf,
  visibleSecurityDetail,
} from './SecurityAuditEvents';

const key = (
  source: AuditLogKey['source'],
  id: number,
  second: number,
): AuditLogKey => ({
  source,
  id,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, second)),
});
const names = (keys: AuditLogKey[]) => keys.map((k) => `${k.source[0]}${k.id}`);

describe('mergeNewestFirst', () => {
  const books = [key('books', 4, 9), key('books', 3, 5), key('books', 2, 1)];
  const security = [key('security', 8, 7), key('security', 7, 5)];

  it('interleaves both sources newest first, books first on a tie', () => {
    expect(names(mergeNewestFirst(books, security, 0, 10))).toEqual([
      'b4',
      's8',
      'b3',
      's7',
      'b2',
    ]);
  });

  it('pages without repeating or skipping a row', () => {
    const pages = [0, 2, 4].flatMap((offset) =>
      names(mergeNewestFirst(books, security, offset, 2)),
    );
    expect(pages).toEqual(['b4', 's8', 'b3', 's7', 'b2']);
    expect(mergeNewestFirst(books, security, 6, 2)).toEqual([]);
  });
});

describe('matchingSecurityEvents', () => {
  it('filters by subject and action together', () => {
    expect(matchingSecurityEvents({ subject: ['SignIn'] })).toEqual([
      'signin_succeeded',
      'signin_failed',
    ]);
    expect(
      matchingSecurityEvents({ subject: ['User'], action: ['deleted'] }),
    ).toEqual(['user_deleted']);
    expect(matchingSecurityEvents({ subject: ['SaleInvoice'] })).toEqual([]);
  });

  it('leaves role changes to the books audit log', () => {
    expect(matchingSecurityEvents({})).not.toContain('role_created');
  });
});

describe('securityEventUserId', () => {
  it('is the person who acted, not the person acted on', () => {
    expect(
      securityEventUserId({ event: 'user_deleted', userId: 5, actorUserId: 1 }),
    ).toBe(1);
    expect(
      securityEventUserId({
        event: 'user_deleted',
        userId: 5,
        actorUserId: null,
      }),
    ).toBeNull();
    expect(
      securityEventUserId({
        event: 'signin_failed',
        userId: 5,
        actorUserId: null,
      }),
    ).toBe(5);
  });
});

describe('visibleSecurityDetail', () => {
  it('keeps only known fields with a plain value', () => {
    expect(
      visibleSecurityDetail(
        JSON.stringify({
          method: 'totp',
          reason: 'has spaces and more',
          email_hash: 'abc',
          token: 'abc',
        }),
      ),
    ).toEqual({ method: 'totp' });
  });

  it('is null for nothing visible, bad JSON and no detail', () => {
    expect(visibleSecurityDetail('{"email_hash":"abc"}')).toBeNull();
    expect(visibleSecurityDetail('{"method":')).toBeNull();
    expect(visibleSecurityDetail(null)).toBeNull();
  });
});

it('has a label for every subject and action', () => {
  const labels = JSON.parse(
    readFileSync(join(__dirname, '../../../i18n/en/audit_log.json'), 'utf8'),
  );
  for (const entry of Object.values(SECURITY_AUDIT_EVENTS)) {
    if (!entry) continue;
    expect(labels).toHaveProperty([`subject.${entry.subject}`]);
    expect(labels).toHaveProperty([`action.${entry.action}`]);
  }
});

describe('tenantUserIdOf', () => {
  it('reads the id of the person in the company, and nothing else', () => {
    expect(tenantUserIdOf('{"tenant_user_id":7,"role":"staff"}')).toBe(7);
    expect(tenantUserIdOf('{"tenant_user_id":"7"}')).toBeNull();
    expect(tenantUserIdOf('not json')).toBeNull();
    expect(tenantUserIdOf(null)).toBeNull();
  });
});
