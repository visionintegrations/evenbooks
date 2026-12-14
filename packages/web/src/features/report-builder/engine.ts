/**
 * M7.4d report builder against the engine (`/api/ob/reports/custom/*`, `/api/ob/report-groups`,
 * `/api/ob/saved-reports`). `request()` camelises answers; specs go out as they are (camelCase keys).
 */
import { request } from '@/data/engine/http';
import { api } from '@/lib/api/client';
import { parseApiError } from '@/lib/api/errors';
import { mapObReport, type ObRawReport } from '@/features/reports/report-model';
import type {
  BuilderField,
  ExportKind,
  ReportBuilderSource,
  ReportGroup,
  ReportSpec,
  SavedBuilderReport,
} from './types';

interface RawSaved {
  id: number;
  name: string;
  groupId?: number | null;
  shared?: boolean | number;
  options?: { spec?: ReportSpec } | null;
}

const mapSaved = (r: RawSaved): SavedBuilderReport => ({
  id: Number(r.id),
  name: r.name,
  groupId: r.groupId ?? null,
  shared: r.shared === undefined ? true : Boolean(r.shared),
  spec: r.options?.spec as ReportSpec,
});

const ACCEPT: Record<ExportKind, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/xlsx',
  csv: 'application/csv',
};

type BlobPost = (
  url: string,
  init: { body: unknown; headers: Record<string, string>; parseAs: 'blob' },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

export const reportBuilderEngine: ReportBuilderSource = {
  async fields(source) {
    const res = await request<{ fields: BuilderField[] }>('GET', '/api/ob/reports/custom/fields', {
      query: { source },
    });
    return res.fields;
  },
  async run(spec) {
    return mapObReport(await request<ObRawReport>('POST', '/api/ob/reports/custom/run', { body: { spec } }));
  },
  async exportFile(spec, kind) {
    const post = (api as unknown as { POST: BlobPost }).POST;
    const { data, error, response } = await post('/api/ob/reports/custom/run', {
      body: { spec },
      headers: { accept: ACCEPT[kind] },
      parseAs: 'blob',
    });
    if (!response.ok) throw parseApiError(response.status, error);
    return data as Blob;
  },
  async groups() {
    return (await request<ReportGroup[]>('GET', '/api/ob/report-groups')).map((g) => ({
      id: Number(g.id),
      name: g.name,
    }));
  },
  async createGroup(name) {
    const g = await request<ReportGroup>('POST', '/api/ob/report-groups', { body: { name } });
    return { id: Number(g.id), name: g.name };
  },
  async getSaved(id) {
    return mapSaved(await request<RawSaved>('GET', '/api/ob/saved-reports/{id}', { path: { id } }));
  },
  async save(input, id) {
    const body = {
      name: input.name,
      report_type: 'custom',
      group_id: input.groupId,
      shared: input.shared,
      options: { spec: input.spec },
    };
    const raw = id
      ? await request<RawSaved>('PUT', '/api/ob/saved-reports/{id}', { path: { id }, body })
      : await request<RawSaved>('POST', '/api/ob/saved-reports', { body });
    return mapSaved(raw);
  },
};
