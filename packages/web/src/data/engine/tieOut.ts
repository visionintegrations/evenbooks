/**
 * M3 tie-out client (`/api/ob/tie-out`, design draft m3-tie-out.md). Compares an uploaded QuickBooks Online report
 * export with the same Evenbooks report.
 *
 * Engine-only: the sample data source has no tie-out, so screens call these functions directly (signed-in
 * sessions only) instead of going through `ds()`.
 *
 * Money stays as the engine's decimal strings ("1234.56"); the screen formats them as text and never does float
 * arithmetic on them. Responses are camelised like every other engine call. Errors carry the engine `payload`
 * (e.g. the file's dates for TIEOUT_DATES_MISMATCH), which `request()` drops, so this module has its own call.
 */
import { api } from '@/lib/api/client';
import { ApiError, parseApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';
import type { EnginePath } from './http';

export type TieOutReport = 'trial-balance' | 'profit-loss' | 'balance-sheet' | 'ar-aging' | 'ap-aging';
export type TieOutBasis = 'accrual' | 'cash';
export type MatchRule =
  | 'manual'
  | 'external-id'
  | 'fixed'
  | 'name'
  | 'leaf-name'
  | 'number'
  | 'total'
  | 'combined';

export interface TieOutLine {
  qboKey: string;
  qboLabel: string;
  section: string;
  kind: 'line' | 'total' | 'computed' | 'combined';
  accountId: number | null;
  contactId: number | null;
  evenbooksLabel: string | null;
  matchRule: MatchRule | null;
  qbo: string[];
  evenbooks: string[];
  diff: string[];
  status: 'match' | 'diff' | 'unmatched';
  notes: string[];
}

export interface TieOutTotal {
  key: string;
  label: string;
  qbo: string[] | null;
  evenbooks: string[];
  diff: string[] | null;
  status: 'match' | 'diff' | 'missing';
}

export interface TieOutCounts {
  lines: number;
  matched: number;
  differences: number;
  unmatchedQbo: number;
  unmatchedEvenbooks: number;
}

export interface TieOutUnmatchedEvenbooks {
  accountId: number | null;
  contactId: number | null;
  label: string;
  evenbooks: string[];
}

export interface TieOutRun {
  id: number;
  fileName: string | null;
  createdAt: string;
  file: {
    company: string | null;
    title: string | null;
    dateLine: string | null;
    fromDate: string | null;
    toDate: string | null;
    basis: TieOutBasis | null;
  };
  report: TieOutReport;
  fromDate: string | null;
  toDate: string;
  basis: TieOutBasis;
  columns: string[];
  ties: boolean;
  lines: TieOutLine[];
  totals: TieOutTotal[];
  unmatchedQbo: TieOutLine[];
  unmatchedEvenbooks: TieOutUnmatchedEvenbooks[];
  counts: TieOutCounts;
  warnings: string[];
  atRunTime?: { ties: boolean; counts: TieOutCounts | null; totals?: TieOutTotal[] } | null;
}

export interface TieOutRunSummary {
  id: number;
  report: TieOutReport;
  fromDate: string | null;
  toDate: string;
  basis: TieOutBasis;
  source: string;
  fileName: string | null;
  ties: boolean;
  counts: TieOutCounts | null;
  createdAt: string;
}

export interface TieOutRunList {
  runs: TieOutRunSummary[];
  pagination: { page: number; pageSize: number; total: number };
}

export interface CreateRunInput {
  file: File;
  report: TieOutReport;
  asOf?: string;
  fromDate?: string;
  toDate?: string;
  basis: TieOutBasis;
  acceptDates?: boolean;
}

export interface MappingInput {
  qboKey: string;
  accountId?: number | null;
  contactId?: number | null;
}

/** An engine error with its code and (camelised) payload. Extends ApiError so `errorMessage()` works. */
export class TieOutError extends ApiError {
  constructor(
    base: ApiError,
    public readonly code: string,
    public readonly payload: unknown,
  ) {
    super(base.message, base.status, base.codes, base.fieldErrors);
    this.name = 'TieOutError';
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type UntypedCall = (
  url: string,
  init: {
    params?: { path?: unknown; query?: unknown };
    body?: unknown;
    parseAs?: 'json' | 'blob';
  },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

function toError(status: number, body: unknown): TieOutError {
  const base = parseApiError(status, body);
  const first = camelize<{ errors?: { type?: string; payload?: unknown }[] }>(body ?? {}).errors?.[0];
  return new TieOutError(base, first?.type ?? '', first?.payload ?? null);
}

async function call<T>(
  method: Method,
  url: EnginePath,
  opts: { path?: Record<string, string | number>; query?: Record<string, unknown>; body?: unknown } = {},
): Promise<T> {
  const fn = (api as unknown as Record<Method, UntypedCall>)[method];
  const query = opts.query
    ? Object.fromEntries(Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== ''))
    : undefined;
  const { data, error, response } = await fn(url, {
    params: { path: opts.path, query },
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
  if (!response.ok) throw toError(response.status, error);
  return camelize<T>(data);
}

/** Multipart fields for POST /runs (snake_case, as the API documents). Pure; exported for tests. */
export function runFormFields(input: Omit<CreateRunInput, 'file'>): Record<string, string> {
  const fields: Record<string, string> = { report: input.report, basis: input.basis, source: 'qbo-csv' };
  if (input.report === 'profit-loss') {
    if (input.fromDate) fields.from_date = input.fromDate;
    if (input.toDate) fields.to_date = input.toDate;
  } else if (input.asOf) {
    fields.as_of = input.asOf;
  }
  if (input.acceptDates) fields.accept_dates = 'true';
  return fields;
}

export const tieOutApi = {
  context: async (): Promise<{ conversionDate: string | null }> => {
    const r = await call<{ conversionDate?: string | null }>('GET', '/api/ob/tie-out/context');
    return { conversionDate: r.conversionDate ? String(r.conversionDate).slice(0, 10) : null };
  },

  createRun: (input: CreateRunInput): Promise<TieOutRun> => {
    const form = new FormData();
    for (const [k, v] of Object.entries(runFormFields(input))) form.append(k, v);
    form.append('file', input.file, input.file.name);
    return call<TieOutRun>('POST', '/api/ob/tie-out/runs', { body: form });
  },

  runs: (opts: { report?: TieOutReport; page?: number } = {}): Promise<TieOutRunList> =>
    call<TieOutRunList>('GET', '/api/ob/tie-out/runs', {
      query: { report: opts.report, page: opts.page },
    }),

  run: (id: number | string): Promise<TieOutRun> =>
    call<TieOutRun>('GET', '/api/ob/tie-out/runs/{id}', { path: { id } }),

  saveMappings: (id: number | string, lines: MappingInput[], saveAsExternalId: boolean): Promise<TieOutRun> =>
    call<TieOutRun>('PUT', '/api/ob/tie-out/runs/{id}/mappings', {
      path: { id },
      body: {
        lines: lines.map((l) => ({
          qbo_key: l.qboKey,
          ...(l.accountId !== undefined ? { account_id: l.accountId } : {}),
          ...(l.contactId !== undefined ? { contact_id: l.contactId } : {}),
        })),
        save_as_external_id: saveAsExternalId,
      },
    }),

  deleteRun: (id: number | string): Promise<{ id: number; deleted: boolean }> =>
    call('DELETE', '/api/ob/tie-out/runs/{id}', { path: { id } }),

  /** The run as CSV; the file name comes from Content-Disposition when the engine sends one. */
  exportCsv: async (id: number | string): Promise<{ blob: Blob; fileName: string }> => {
    const fn = (api as unknown as Record<Method, UntypedCall>).GET;
    const { data, error, response } = await fn('/api/ob/tie-out/runs/{id}/export.csv', {
      params: { path: { id } },
      parseAs: 'blob',
    });
    if (!response.ok) throw toError(response.status, error);
    const disposition = response.headers.get('content-disposition') ?? '';
    const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
    return { blob: data as Blob, fileName: name ?? `tie-out-${id}.csv` };
  },
};
