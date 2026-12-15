/**
 * M1 QuickBooks Online CSV/Excel import client (`/api/ob/migration/qbo/:resource/{dry-run,commit}`, design
 * m1-import-web.md, engine design m1-csv-import.md).
 *
 * Engine-only, like tieOut.ts: sample sessions use `features/import/mocks.ts` instead (picked in
 * `features/import/queries.ts`). Errors keep the engine `payload` (the fresh plan on IMPORT_VALIDATION_FAILED,
 * the limit on IMPORT_FILE_TOO_LARGE), which `request()` drops, so this module has its own call. Amounts in
 * `data` are display-only engine values: never do arithmetic on them.
 */
import { api } from '@/lib/api/client';
import { ApiError, parseApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';
import type { EnginePath } from './http';

export const QBO_RESOURCES = [
  'accounts',
  'customers',
  'vendors',
  'items',
  'invoices',
  'bills',
  // G38 (design m8-g38-import.md): transactions, one file row per line.
  'journal-entries',
  'expenses',
  'estimates',
  'sales-receipts',
  'credit-memos',
] as const;
export type QboResource = (typeof QBO_RESOURCES)[number];

export const isQboResource = (value: unknown): value is QboResource =>
  typeof value === 'string' && (QBO_RESOURCES as readonly string[]).includes(value);

export interface QboRowError {
  code: string;
  message: string;
  field?: string;
}

export type QboPlanAction = 'create' | 'update' | 'match';

export interface QboPlanRow {
  /** 1-based row number in the uploaded file. */
  row: number;
  /** Transaction imports (G38): every file row of the transaction. */
  rows?: number[];
  key: string;
  /** null when the row has errors and could not be planned. */
  action: QboPlanAction | null;
  entityId: number | null;
  errors: QboRowError[];
  warnings: string[];
  data: Record<string, unknown> | null;
}

export interface QboPlan {
  resource: QboResource;
  source: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  /** canonical field -> header text found in the file */
  columns: Record<string, string>;
  rows: QboPlanRow[];
}

export interface QboCommitRow {
  row: number;
  key: string;
  id: number | null;
  action: QboPlanAction | null;
  error?: { code: string; message: string };
}

export interface QboCommitResult {
  resource: QboResource;
  source: string;
  totalRows: number;
  skipped: number;
  created: number;
  updated: number;
  matched: number;
  failed: number;
  rows: QboCommitRow[];
}

export interface ImportInput {
  file: File;
  conversionDate?: string;
  source?: string;
  skipInvalid?: boolean;
}

/** An engine error with its code and camelised payload. Extends ApiError so `errorMessage()` works. */
export class QboImportError extends ApiError {
  constructor(
    base: ApiError,
    public readonly code: string,
    public readonly payload: unknown,
  ) {
    super(base.message, base.status, base.codes, base.fieldErrors);
    this.name = 'QboImportError';
  }
}

type UntypedCall = (
  url: string,
  init: { params?: { path?: unknown }; body?: unknown },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

function toError(status: number, body: unknown): QboImportError {
  const base = parseApiError(status, body);
  const first = camelize<{ errors?: { type?: string; payload?: unknown }[] }>(body ?? {}).errors?.[0];
  return new QboImportError(base, first?.type ?? '', first?.payload ?? null);
}

async function post<T>(url: EnginePath, resource: QboResource, body: FormData): Promise<T> {
  const fn = (api as unknown as Record<'POST', UntypedCall>).POST;
  const { data, error, response } = await fn(url, { params: { path: { resource } }, body });
  if (!response.ok) throw toError(response.status, error);
  return camelize<T>(data);
}

/** Multipart fields besides the file (snake_case, as the API documents). Pure; exported for tests. */
export function importFormFields(input: Omit<ImportInput, 'file'>): Record<string, string> {
  const fields: Record<string, string> = {};
  const source = input.source?.trim();
  if (source) fields.source = source;
  if (input.conversionDate) fields.conversion_date = input.conversionDate;
  if (input.skipInvalid) fields.skip_invalid = 'true';
  return fields;
}

function formOf(input: ImportInput): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(importFormFields(input))) form.append(k, v);
  form.append('file', input.file, input.file.name);
  return form;
}

export const qboImportApi = {
  dryRun: (resource: QboResource, input: ImportInput): Promise<QboPlan> =>
    post<QboPlan>('/api/ob/migration/qbo/{resource}/dry-run', resource, formOf(input)),

  commit: (resource: QboResource, input: ImportInput): Promise<QboCommitResult> =>
    post<QboCommitResult>('/api/ob/migration/qbo/{resource}/commit', resource, formOf(input)),
};
