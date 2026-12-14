/**
 * M8 P7 attachments (design/m8-p7-register-attachments.md). Uploads go to the engine's `POST /api/attachments`;
 * listing, linking (contacts too), unlinking, downloading and deleting go through Evenbooks `ob/attachments`
 * (the key holds a `/`, so it never travels in a path).
 *
 * `att()` picks the engine or an in-memory sample store, like `ds()`.
 */
import { queryOptions } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { parseApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';
import { request, requestBlob } from './engine/http';
import { isSampleData } from './source';
import {
  mapAttachment,
  type AttachmentFile,
  type AttachmentModelRef,
  type RawAttachment,
} from './attachment-wire';

export * from './attachment-wire';

export interface AttachmentsSource {
  /** Whether the server can store files. */
  status(): Promise<{ configured: boolean }>;
  /** Every file, or the files of one record. */
  list(filter?: { modelRef: AttachmentModelRef; modelId: string }): Promise<AttachmentFile[]>;
  upload(file: File): Promise<AttachmentFile>;
  download(key: string): Promise<Blob>;
  link(key: string, modelRef: AttachmentModelRef, modelId: string): Promise<void>;
  unlink(key: string, modelRef: AttachmentModelRef, modelId: string): Promise<void>;
  remove(key: string): Promise<void>;
}

type UntypedPost = (
  url: string,
  init: { body: FormData },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

export const engineAttachments: AttachmentsSource = {
  status: () => request<{ configured: boolean }>('GET', '/api/ob/attachments/status'),

  async list(filter) {
    const res = await request<{ data?: RawAttachment[] }>('GET', '/api/ob/attachments', {
      query: filter ? { modelRef: filter.modelRef, modelId: filter.modelId } : undefined,
    });
    return (res.data ?? []).map(mapAttachment);
  },

  async upload(file) {
    const form = new FormData();
    form.append('file', file, file.name);
    const post = (api as unknown as { POST: UntypedPost }).POST;
    const { data, error, response } = await post('/api/attachments', { body: form });
    if (!response.ok) throw parseApiError(response.status, error);
    const res = camelize<{ data?: RawAttachment }>(data);
    return mapAttachment({ ...res.data!, originName: res.data?.originName ?? file.name, createdAt: null });
  },

  download: (key) => requestBlob('/api/ob/attachments/file', { query: { key } }),

  async link(key, modelRef, modelId) {
    await request('POST', '/api/ob/attachments/link', { body: { key, modelRef, modelId: Number(modelId) } });
  },

  async unlink(key, modelRef, modelId) {
    await request('POST', '/api/ob/attachments/unlink', {
      body: { key, modelRef, modelId: Number(modelId) },
    });
  },

  async remove(key) {
    await request('DELETE', '/api/ob/attachments', { query: { key } });
  },
};

// --- Sample sessions: an in-memory store (lost on reload) -----------------------------------------------------

interface SampleFile extends AttachmentFile {
  blob: Blob;
}
const sampleFiles: SampleFile[] = [];
let sampleSeq = 0;

export const sampleAttachments: AttachmentsSource = {
  status: async () => ({ configured: true }),
  async list(filter) {
    return sampleFiles
      .filter(
        (f) => !filter || f.links.some((l) => l.modelRef === filter.modelRef && l.modelId === filter.modelId),
      )
      .map(({ blob: _blob, ...f }) => ({ ...f, links: [...f.links] }));
  },
  async upload(file) {
    sampleSeq += 1;
    const f: SampleFile = {
      key: `sample/${sampleSeq}`,
      name: file.name,
      size: file.size,
      mimeType: file.type,
      uploadedAt: new Date().toISOString(),
      links: [],
      blob: file,
    };
    sampleFiles.unshift(f);
    const { blob: _blob, ...out } = f;
    return out;
  },
  async download(key) {
    const f = sampleFiles.find((x) => x.key === key);
    if (!f) throw new Error('The file was not found.');
    return f.blob;
  },
  async link(key, modelRef, modelId) {
    const f = sampleFiles.find((x) => x.key === key);
    if (f && !f.links.some((l) => l.modelRef === modelRef && l.modelId === modelId))
      f.links.push({ modelRef, modelId, label: '' });
  },
  async unlink(key, modelRef, modelId) {
    const f = sampleFiles.find((x) => x.key === key);
    if (f) f.links = f.links.filter((l) => !(l.modelRef === modelRef && l.modelId === modelId));
  },
  async remove(key) {
    const i = sampleFiles.findIndex((x) => x.key === key);
    if (i >= 0) sampleFiles.splice(i, 1);
  },
};

export function att(): AttachmentsSource {
  return isSampleData() ? sampleAttachments : engineAttachments;
}

export const ATTACHMENT_KEYS = { all: ['attachments'] as const };

export const attachmentQueries = {
  status: () =>
    queryOptions({
      queryKey: [...ATTACHMENT_KEYS.all, 'status', isSampleData()],
      queryFn: () => att().status(),
      staleTime: 60_000,
    }),
  list: (filter?: { modelRef: AttachmentModelRef; modelId: string }) =>
    queryOptions({
      queryKey: [
        ...ATTACHMENT_KEYS.all,
        'list',
        filter?.modelRef ?? '',
        filter?.modelId ?? '',
        isSampleData(),
      ],
      queryFn: () => att().list(filter),
    }),
};

/** Links on a saved transaction: after an edit, unlink the files the user removed from the form. */
export async function unlinkRemoved(
  before: string[],
  after: string[],
  modelRef: AttachmentModelRef,
  modelId: string,
): Promise<void> {
  const keep = new Set(after);
  await Promise.all(before.filter((k) => !keep.has(k)).map((k) => att().unlink(k, modelRef, modelId)));
}
