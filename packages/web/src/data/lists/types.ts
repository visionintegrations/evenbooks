/** M8 P9a (design/m8-p9-small-items.md): classes and locations, the audit log and list export. */

export type DimensionKind = 'class' | 'location';

/** One class or location, active or not. */
export interface DimensionRow {
  id: string;
  name: string;
  active: boolean;
}

export interface AuditLogQuery {
  page: number;
  pageSize: number;
  /** ISO dates (yyyy-mm-dd), inclusive. */
  from?: string;
  to?: string;
  userId?: number;
  subject?: string;
  action?: string;
}

export interface AuditLogRow {
  /** `source-id`: entry ids repeat between the books and the security events. */
  id: string;
  createdAt: string;
  /** Null when the system did it. */
  userId: number | null;
  userName: string;
  userEmail: string;
  action: string;
  subject: string;
  subjectId: number | null;
  summary: string;
  metadata: Record<string, unknown> | null;
  /** Address of the caller; empty when none was recorded. */
  ip: string;
}

export interface AuditLogPage {
  rows: AuditLogRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AuditFilterOption {
  key: string;
  label: string;
}

export interface AuditFilterOptions {
  subjects: AuditFilterOption[];
  actions: AuditFilterOption[];
}

export type ExportFormat = 'csv' | 'xlsx';
