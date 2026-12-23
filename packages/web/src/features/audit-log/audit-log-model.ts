import type { AuditFilterOption, AuditLogQuery, AuditLogRow } from '@/data/lists/types';
import { toIso } from '@/lib/dates';

/** Catalogue key; the report has its own screen, not the engine-plan viewer. */
export const AUDIT_LOG_REPORT_KEY = 'audit-log';

export const AUDIT_PAGE_SIZE = 20;

/**
 * Default range: the last 30 days up to now. No `to` is sent: the engine reads date filters in server time,
 * so a `to` of the user's local date could end before the user's own day does.
 */
export function defaultAuditQuery(now: Date = new Date()): AuditLogQuery {
  const from = new Date(now);
  from.setDate(from.getDate() - 29);
  return { page: 1, pageSize: AUDIT_PAGE_SIZE, from: toIso(from) };
}

/** "Showing 21–40 of 53". */
export function pageSummary(page: number, pageSize: number, total: number): string {
  if (total === 0) return 'No events';
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return `Showing ${first}–${last} of ${total}`;
}

/** The engine pages through the newest entries only, up to this many. */
export const MAX_AUDIT_DEPTH = 10_000;

export const pageCount = (pageSize: number, total: number) =>
  Math.max(1, Math.ceil(Math.min(total, MAX_AUDIT_DEPTH) / pageSize));

/** Who did it. An id without a name is a person who is no longer in the company, never the system. */
export function userLabel(row: Pick<AuditLogRow, 'userId' | 'userName' | 'userEmail'>): string {
  return row.userName || row.userEmail || (row.userId === null ? 'System' : 'Former or removed user');
}

/** Label of a subject or action key, falling back to the key with spaces. */
export function optionLabel(options: AuditFilterOption[] | undefined, key: string): string {
  const hit = options?.find((o) => o.key === key);
  if (hit) return hit.label;
  return key
    .replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`)
    .replace(/[_-]/g, ' ')
    .replace(/^\w/, (m) => m.toUpperCase());
}

/** Local date and time of an ISO timestamp, e.g. "Dec 10, 2026, 3:42 PM". */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
