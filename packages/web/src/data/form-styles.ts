/**
 * M8 P8 custom form styles (design/m8-p8-inventory-styles.md, G18): the engine's pdf templates
 * (`/api/pdf-templates`, one default per form type) and the Evenbooks preview endpoint
 * (`POST /api/ob/form-styles/preview` → HTML, shown only in a sandboxed iframe). Attributes are camelCase in the
 * web and sent snake_case. Sample sessions keep styles in memory.
 */
import { queryOptions } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { str } from '@/lib/api/normalize';
import { request, requestText } from './engine/http';
import { isSampleData } from './source';

export type FormStyleResource =
  'SaleInvoice' | 'SaleEstimate' | 'SaleReceipt' | 'CreditNote' | 'PaymentReceive';

/** `primaryColor`, `secondaryColor`, `companyLogoKey`, `show*` flags and `*Label` texts. */
export type FormStyleAttributes = Record<string, string | boolean>;

export interface FormStyleSummary {
  id: string;
  name: string;
  resource: string;
  isDefault: boolean;
  /** The seeded "Standard" style: it can't be deleted. */
  predefined: boolean;
}

export interface FormStyle extends FormStyleSummary {
  /** As saved (may lack keys; the editor fills defaults). */
  attributes: Record<string, unknown>;
  /** Presigned URL of the saved logo, or null. */
  logoUri: string | null;
}

export interface FormStylesSource {
  list(resource?: FormStyleResource): Promise<FormStyleSummary[]>;
  get(id: string): Promise<FormStyle>;
  create(s: { name: string; resource: FormStyleResource; attributes: FormStyleAttributes }): Promise<string>;
  update(id: string, s: { name: string; attributes: FormStyleAttributes }): Promise<void>;
  makeDefault(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** HTML of the form type's paper template with these attributes and sample lines. */
  preview(resource: FormStyleResource, attributes: FormStyleAttributes): Promise<string>;
}

type Id = number | string;
export interface RawFormStyle {
  id: Id;
  templateName?: string | null;
  resource: string;
  default?: boolean | number | null;
  predefined?: boolean | number | null;
  attributes?: Record<string, unknown> | null;
  companyLogoUri?: string | null;
}

export function mapFormStyle(r: RawFormStyle): FormStyle {
  return {
    id: String(r.id),
    name: str(r.templateName) ?? '',
    resource: r.resource,
    isDefault: Boolean(r.default),
    predefined: Boolean(r.predefined),
    attributes: r.attributes ?? {},
    logoUri: str(r.companyLogoUri) ?? null,
  };
}

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const isStyleKey = (k: string) =>
  k === 'primaryColor' ||
  k === 'secondaryColor' ||
  k === 'companyLogoKey' ||
  k.startsWith('show') ||
  k.endsWith('Label');

/** Style keys only, snake_case; blank colours and logo key are left out (the engine then uses the company's). */
export function wireAttributes(attributes: FormStyleAttributes): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(attributes)) {
    if (!isStyleKey(k)) continue;
    if ((k === 'primaryColor' || k === 'secondaryColor' || k === 'companyLogoKey') && v === '') continue;
    out[snake(k)] = v;
  }
  return out;
}

export function previewBody(resource: FormStyleResource, attributes: FormStyleAttributes) {
  return { resource, attributes: wireAttributes(attributes) };
}

const byName = (a: FormStyleSummary, b: FormStyleSummary) =>
  a.resource.localeCompare(b.resource) ||
  Number(b.predefined) - Number(a.predefined) ||
  a.name.localeCompare(b.name);

export const engineFormStyles: FormStylesSource = {
  async list(resource) {
    const res = await request<RawFormStyle[] | { data?: RawFormStyle[] }>('GET', '/api/pdf-templates', {
      query: resource ? { resource } : undefined,
    });
    const rows = Array.isArray(res) ? res : (res.data ?? []);
    return rows.map(mapFormStyle).map(({ attributes: _a, logoUri: _l, ...s }) => s);
  },
  async get(id) {
    const res = await request<RawFormStyle & { data?: RawFormStyle }>('GET', '/api/pdf-templates/{id}', {
      path: { id },
    });
    return mapFormStyle(res.data ?? res);
  },
  async create(s) {
    const res = await request<{ id?: Id; data?: { id?: Id } }>('POST', '/api/pdf-templates', {
      body: { template_name: s.name.trim(), resource: s.resource, attributes: wireAttributes(s.attributes) },
    });
    return String(res.id ?? res.data?.id ?? '');
  },
  async update(id, s) {
    await request('PUT', '/api/pdf-templates/{id}', {
      path: { id },
      body: { template_name: s.name.trim(), attributes: wireAttributes(s.attributes) },
    });
  },
  async makeDefault(id) {
    await request('PUT', '/api/pdf-templates/{id}/assign-default', { path: { id }, body: {} });
  },
  async remove(id) {
    await request('DELETE', '/api/pdf-templates/{id}', { path: { id } });
  },
  preview: (resource, attributes) =>
    requestText('/api/ob/form-styles/preview', previewBody(resource, attributes)),
};

// --- Sample sessions: an in-memory store (lost on reload) -----------------------------------------------------

const RESOURCES: FormStyleResource[] = [
  'SaleInvoice',
  'SaleEstimate',
  'SaleReceipt',
  'CreditNote',
  'PaymentReceive',
];
const sampleStore: FormStyle[] = RESOURCES.map((resource, i) => ({
  id: `s${i + 1}`,
  name: 'Standard',
  resource,
  isDefault: true,
  predefined: true,
  attributes: {},
  logoUri: null,
}));
let sampleSeq = sampleStore.length;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function samplePreviewHtml(resource: FormStyleResource, a: FormStyleAttributes): string {
  const colour =
    typeof a.primaryColor === 'string' && /^#[0-9a-f]{6}$/i.test(a.primaryColor) ? a.primaryColor : '#333';
  const labels = Object.entries(a)
    .filter(([k, v]) => k.endsWith('Label') && typeof v === 'string')
    .filter(([k]) => a[`show${k.charAt(0).toUpperCase()}${k.slice(1, -5)}`] !== false)
    .map(([, v]) => `<li>${escapeHtml(String(v))}</li>`)
    .join('');
  return `<html><body style="font-family:sans-serif"><h1 style="color:${colour}">${resource} (sample preview)</h1><ul>${labels}</ul></body></html>`;
}

const notFound = () => new ApiError('This form style was not found.', 404);

export const sampleFormStyles: FormStylesSource = {
  async list(resource) {
    return sampleStore
      .filter((s) => !resource || s.resource === resource)
      .map(({ attributes: _a, logoUri: _l, ...s }) => s)
      .sort(byName);
  },
  async get(id) {
    const s = sampleStore.find((x) => x.id === id);
    if (!s) throw notFound();
    return { ...s, attributes: { ...s.attributes } };
  },
  async create(s) {
    const id = `s${++sampleSeq}`;
    sampleStore.push({
      id,
      name: s.name.trim(),
      resource: s.resource,
      isDefault: false,
      predefined: false,
      attributes: { ...s.attributes },
      logoUri: null,
    });
    return id;
  },
  async update(id, s) {
    const x = sampleStore.find((y) => y.id === id);
    if (!x) throw notFound();
    Object.assign(x, { name: s.name.trim(), attributes: { ...s.attributes } });
  },
  async makeDefault(id) {
    const x = sampleStore.find((y) => y.id === id);
    if (!x) throw notFound();
    for (const y of sampleStore) if (y.resource === x.resource) y.isDefault = y.id === id;
  },
  async remove(id) {
    const i = sampleStore.findIndex((y) => y.id === id);
    if (i < 0) throw notFound();
    const [x] = sampleStore.splice(i, 1);
    if (x!.predefined) {
      sampleStore.splice(i, 0, x!);
      throw new ApiError('The Standard style can’t be deleted.', 400);
    }
    if (x!.isDefault) {
      const standard = sampleStore.find((y) => y.resource === x!.resource && y.predefined);
      if (standard) standard.isDefault = true;
    }
  },
  async preview(resource, attributes) {
    return samplePreviewHtml(resource, attributes);
  },
};

export function fss(): FormStylesSource {
  return isSampleData() ? sampleFormStyles : engineFormStyles;
}

export const FORM_STYLE_KEYS = { all: ['form-styles'] as const };

export const formStyleQueries = {
  list: () =>
    queryOptions({ queryKey: ['form-styles', 'list', isSampleData()], queryFn: () => fss().list() }),
  one: (id: string) =>
    queryOptions({ queryKey: ['form-styles', 'one', id, isSampleData()], queryFn: () => fss().get(id) }),
};
