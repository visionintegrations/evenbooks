/**
 * Engine calls for M8 P9a (design/m8-p9-small-items.md "Engine findings"):
 * - classes and locations: `/api/ob/classes`, `/api/ob/locations` (list, add, rename, (de)activate; no delete);
 * - the audit log: `/api/audit-logs` and `/api/audit-logs/filter-options`;
 * - list export: `/api/export?resource=` with `Accept: application/csv | application/xlsx`.
 * Responses arrive snake_case and are camelised by `request()`.
 */
import { ApiError } from '@/lib/api/errors';
import { bool } from '@/lib/api/normalize';
import { request, requestBlob } from '../engine/http';
import type {
  AuditFilterOptions,
  AuditLogPage,
  AuditLogQuery,
  AuditLogRow,
  DimensionKind,
  DimensionRow,
  ExportFormat,
} from './types';
import type { ListsSource } from './source';

interface RawOption {
  id: number;
  name: string;
  active?: boolean | number | null;
}

interface RawAuditRow {
  id: number;
  source?: 'books' | 'security';
  userId?: number | null;
  userName?: string | null;
  userEmail?: string | null;
  action: string;
  subject: string;
  subjectId?: number | null;
  summary?: string | null;
  metadata?: Record<string, unknown> | null;
  ip?: string | null;
  createdAt: string;
}

interface RawAuditPage {
  data: RawAuditRow[];
  pagination: { total: number; page: number; pageSize: number };
}

/** Engine dimension error codes → our own words. */
const DIMENSION_MESSAGES: Record<string, string> = {
  DIMENSION_OPTION_NAME_INVALID: 'Enter a name.',
  DIMENSION_OPTION_NAME_EXISTS:
    'That name is already used, maybe by an inactive entry. Show inactive entries and make that one active instead.',
  DIMENSION_OPTION_NOT_FOUND: 'That entry no longer exists. Refresh the list.',
  CLASS_TRACKING_OFF: 'Class tracking is off. Turn it on in Settings → Advanced → Categories.',
  LOCATION_TRACKING_OFF: 'Location tracking is off. Turn it on in Settings → Advanced → Categories.',
};

/** Rewrites a dimension ApiError's message in our words; other errors pass through. */
export function dimensionError(err: unknown): unknown {
  if (!(err instanceof ApiError)) return err;
  const message = err.codes.map((c) => DIMENSION_MESSAGES[c]).find(Boolean);
  return message ? new ApiError(message, err.status, err.codes, { name: message }) : err;
}

const base = (kind: DimensionKind) => (kind === 'class' ? '/api/ob/classes' : '/api/ob/locations');
const one = (kind: DimensionKind) => (kind === 'class' ? '/api/ob/classes/{id}' : '/api/ob/locations/{id}');

export const mapOption = (o: RawOption): DimensionRow => ({
  id: String(o.id),
  name: o.name,
  active: o.active === undefined || o.active === null ? true : bool(o.active),
});

export const mapAuditRow = (r: RawAuditRow): AuditLogRow => ({
  id: `${r.source ?? 'books'}-${r.id}`,
  createdAt: r.createdAt,
  userId: r.userId ?? null,
  userName: r.userName ?? '',
  userEmail: r.userEmail ?? '',
  action: r.action,
  subject: r.subject,
  subjectId: r.subjectId ?? null,
  summary: r.summary ?? '',
  metadata: r.metadata ?? null,
  ip: r.ip ?? '',
});

const ACCEPT: Record<ExportFormat, string> = { csv: 'application/csv', xlsx: 'application/xlsx' };
const BLOB_TYPE: Record<ExportFormat, string> = {
  csv: 'text/csv;charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

async function wrap<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw dimensionError(err);
  }
}

export const engineLists: ListsSource = {
  dimensionOptions: async (kind, includeInactive) =>
    (
      await wrap(
        request<RawOption[]>('GET', base(kind), {
          query: includeInactive ? { include_inactive: 'true' } : undefined,
        }),
      )
    ).map(mapOption),
  createDimensionOption: async (kind, name) =>
    mapOption(await wrap(request<RawOption>('POST', base(kind), { body: { name } }))),
  editDimensionOption: async (kind, id, patch) =>
    mapOption(await wrap(request<RawOption>('PUT', one(kind), { path: { id }, body: patch }))),

  auditLogs: async (query: AuditLogQuery): Promise<AuditLogPage> => {
    const raw = await request<RawAuditPage>('GET', '/api/audit-logs', {
      query: {
        page: query.page,
        page_size: query.pageSize,
        from: query.from,
        to: query.to,
        user_id: query.userId,
        subject: query.subject,
        action: query.action,
      },
    });
    return {
      rows: (raw.data ?? []).map(mapAuditRow),
      total: raw.pagination?.total ?? 0,
      page: raw.pagination?.page ?? query.page,
      pageSize: raw.pagination?.pageSize ?? query.pageSize,
    };
  },
  auditFilterOptions: async (): Promise<AuditFilterOptions> => {
    const raw = await request<Partial<AuditFilterOptions>>('GET', '/api/audit-logs/filter-options');
    return { subjects: raw.subjects ?? [], actions: raw.actions ?? [] };
  },

  exportList: async (resource, format) => {
    const blob = await requestBlob('/api/export', {
      query: { resource },
      headers: { Accept: ACCEPT[format] },
    });
    return new Blob([blob], { type: BLOB_TYPE[format] });
  },
};
