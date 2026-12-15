import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api/client';
import { setSession } from '@/lib/auth/session';
import {
  commitInBatches,
  importFormFields,
  qboImportApi,
  QboImportError,
  type QboCommitResult,
} from './qboImport';

interface Seen {
  method: string;
  path: string;
  fields: Record<string, string>;
  fileName: string | null;
}

/**
 * Stubs `api.POST` and records the multipart fields. (jsdom's FormData can't pass through Node's Request, so
 * the seam is the typed client rather than fetch; the tie-out e2e covers the real upload.)
 */
function stubMultipart(reply: (path: string) => { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  vi.spyOn(api, 'POST').mockImplementation((async (
    url: string,
    init: { params: { path: { resource: string } }; body: FormData },
  ) => {
    const path = url.replace('{resource}', init.params.path.resource);
    const fields: Record<string, string> = {};
    let fileName: string | null = null;
    init.body.forEach((v, k) => {
      if (typeof v === 'string') fields[k] = v;
      else fileName = (v as File).name;
    });
    seen.push({ method: 'POST', path, fields, fileName });
    const r = reply(path);
    const status = r.status ?? 200;
    const ok = status < 400;
    return {
      data: ok ? r.body : undefined,
      error: ok ? undefined : r.body,
      response: new Response(null, { status }),
    };
  }) as never);
  return seen;
}

const file = () => new File(['Customer\nAcme'], 'customers.csv', { type: 'text/csv' });

describe('qboImport engine client', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.restoreAllMocks();
    setSession(null);
  });

  it('continues list imports (tax rates) at next_batch_start until done', async () => {
    let call = 0;
    const seen = stubMultipart(() => {
      call += 1;
      return {
        body: {
          resource: 'tax-rates',
          source: 'qbo-csv',
          total_rows: 2,
          skipped: 0,
          created: 1,
          updated: 0,
          matched: 0,
          failed: 0,
          rows: [{ row: call + 1, key: `T${call}`, id: call, action: 'create' }],
          batch_start: call - 1,
          next_batch_start: call === 1 ? 1 : null,
        },
      };
    });
    const out = await qboImportApi.commit('tax-rates', { file: file() });
    expect(seen.map((s) => [s.path, s.fields.batch_start ?? null])).toEqual([
      ['/api/ob/migration/qbo/tax-rates/commit', null],
      ['/api/ob/migration/qbo/tax-rates/commit', '1'],
    ]);
    expect(out).toMatchObject({ created: 2, nextBatchStart: null });
  });

  it('builds snake_case multipart fields; skip_invalid only when set', () => {
    expect(importFormFields({})).toEqual({});
    expect(
      importFormFields({ conversionDate: '2025-12-31', source: ' qbo-csv ', skipInvalid: false }),
    ).toEqual({
      conversion_date: '2025-12-31',
      source: 'qbo-csv',
    });
    expect(importFormFields({ skipInvalid: true, source: '' })).toEqual({ skip_invalid: 'true' });
  });

  it('posts the dry run to the resource path and camelises the plan', async () => {
    const seen = stubMultipart(() => ({
      body: {
        resource: 'invoices',
        source: 'qbo-csv',
        total_rows: 2,
        valid_rows: 1,
        error_rows: 1,
        columns: { open_balance: 'Open balance', customer: 'Customer' },
        rows: [
          {
            row: 5,
            key: 'INV-1',
            action: 'create',
            entity_id: null,
            errors: [],
            warnings: ['Terms "Net 45" will be created.'],
            data: { contact_name: 'Acme', open_cents: 1250 },
          },
          {
            row: 6,
            key: 'INV-2',
            action: null,
            entity_id: null,
            errors: [{ code: 'DATE_INVALID', message: 'Date is missing or not a date.', field: 'date' }],
            warnings: [],
            data: null,
          },
        ],
      },
    }));
    const plan = await qboImportApi.dryRun('invoices', { file: file(), conversionDate: '2025-12-31' });
    expect(seen[0]!).toMatchObject({
      method: 'POST',
      path: '/api/ob/migration/qbo/invoices/dry-run',
      fields: { conversion_date: '2025-12-31' },
      fileName: 'customers.csv',
    });
    expect(plan).toMatchObject({ totalRows: 2, validRows: 1, errorRows: 1 });
    expect(plan.columns).toEqual({ openBalance: 'Open balance', customer: 'Customer' });
    expect(plan.rows[0]!).toMatchObject({ entityId: null, data: { contactName: 'Acme', openCents: 1250 } });
    expect(plan.rows[1]!.errors[0]).toEqual({
      code: 'DATE_INVALID',
      message: 'Date is missing or not a date.',
      field: 'date',
    });
  });

  it('posts the commit with skip_invalid and returns the counts', async () => {
    const seen = stubMultipart(() => ({
      body: {
        resource: 'customers',
        source: 'qbo-csv',
        total_rows: 3,
        skipped: 1,
        created: 1,
        updated: 1,
        matched: 0,
        failed: 0,
        rows: [{ row: 2, key: 'Acme', action: 'create', id: 9 }],
      },
    }));
    const result = await qboImportApi.commit('customers', { file: file(), skipInvalid: true });
    expect(seen[0]!.path).toBe('/api/ob/migration/qbo/customers/commit');
    expect(seen[0]!.fields).toEqual({ skip_invalid: 'true' });
    expect(result).toMatchObject({ totalRows: 3, skipped: 1, created: 1, updated: 1, rows: [{ id: 9 }] });
  });

  it('throws QboImportError with the code and the fresh plan on IMPORT_VALIDATION_FAILED', async () => {
    stubMultipart(() => ({
      status: 400,
      body: {
        errors: [
          {
            type: 'IMPORT_VALIDATION_FAILED',
            message: '1 of 2 rows have errors.',
            payload: { total_rows: 2, error_rows: 1, valid_rows: 1, rows: [] },
          },
        ],
      },
    }));
    const err = await qboImportApi.commit('vendors', { file: file() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QboImportError);
    expect(err).toMatchObject({
      code: 'IMPORT_VALIDATION_FAILED',
      status: 400,
      payload: { totalRows: 2, errorRows: 1, validRows: 1, rows: [] },
    });
  });
});

describe('commitInBatches (G38 slice 2)', () => {
  const part = (over: Partial<QboCommitResult>): QboCommitResult => ({
    resource: 'journal-entries',
    source: 'qbo-csv',
    totalRows: 3,
    skipped: 0,
    created: 1,
    updated: 0,
    matched: 0,
    failed: 0,
    rows: [],
    ...over,
  });

  it('keeps committing from next_batch_start and adds the batches up', async () => {
    const seen: number[] = [];
    const out = await commitInBatches(async (start) => {
      seen.push(start);
      return part({
        batchStart: start,
        nextBatchStart: start < 2 ? start + 1 : null,
        rows: [{ row: start + 2, key: `JE-${start}`, id: start, action: 'create' }],
      });
    });
    expect(seen).toEqual([0, 1, 2]);
    expect(out).toMatchObject({ created: 3, batchStart: 0, nextBatchStart: null });
    expect(out.rows.map((r) => r.key)).toEqual(['JE-0', 'JE-1', 'JE-2']);
  });

  it('stops when the engine does not move forward', async () => {
    const send = vi.fn(async () => part({ nextBatchStart: 0 }));
    const out = await commitInBatches(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(out.created).toBe(1);
  });

  it('sends batch_start only after the first batch', () => {
    expect(importFormFields({ batchStart: 0 })).toEqual({});
    expect(importFormFields({ batchStart: 40 })).toEqual({ batch_start: '40' });
  });
});
