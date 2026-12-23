import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { engineLists as E } from './engine';

const path = (req: Request) => new URL(req.url).pathname;

describe('P9a engine calls (wire shape)', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('lists classes, active only by default and with include_inactive on request', async () => {
    const calls = stubEngine((req) =>
      path(req) === '/api/ob/classes'
        ? {
            body: [
              { id: 1, name: 'North', active: 1 },
              { id: 2, name: 'Old', active: 0 },
            ],
          }
        : undefined,
    );
    expect(await E.dimensionOptions('class', false)).toEqual([
      { id: '1', name: 'North', active: true },
      { id: '2', name: 'Old', active: false },
    ]);
    await E.dimensionOptions('class', true);
    expect(calls[0]!.search).toBe('');
    expect(calls[1]!.search).toBe('?include_inactive=true');
  });

  it('adds a location and renames / deactivates by id', async () => {
    const calls = stubEngine((req, body) => {
      if (req.method === 'POST' && path(req) === '/api/ob/locations')
        return { body: { id: 7, name: 'Harbor' } };
      if (req.method === 'PUT' && path(req) === '/api/ob/locations/7')
        return { body: { id: 7, name: 'Coast', active: (body as { active?: boolean }).active ?? true } };
      return undefined;
    });
    expect(await E.createDimensionOption('location', 'Harbor')).toEqual({
      id: '7',
      name: 'Harbor',
      active: true,
    });
    expect(await E.editDimensionOption('location', '7', { name: 'Coast' })).toMatchObject({ name: 'Coast' });
    expect(await E.editDimensionOption('location', '7', { active: false })).toMatchObject({ active: false });
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/ob/locations', { name: 'Harbor' }],
      ['PUT', '/api/ob/locations/7', { name: 'Coast' }],
      ['PUT', '/api/ob/locations/7', { active: false }],
    ]);
  });

  it.each([
    ['DIMENSION_OPTION_NAME_EXISTS', /already used/],
    ['DIMENSION_OPTION_NAME_INVALID', /Enter a name/],
    ['CLASS_TRACKING_OFF', /Class tracking is off/],
    ['DIMENSION_OPTION_NOT_FOUND', /no longer exists/],
  ])('maps %s to our own words', async (type, message) => {
    stubEngine(() => ({ status: 400, body: { errors: [{ type, code: 400 }] } }));
    const err = await E.createDimensionOption('class', 'X').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toMatch(message);
    expect((err as ApiError).fieldErrors.name).toMatch(message);
  });

  it('reads an audit log page with filters sent snake_case', async () => {
    const calls = stubEngine((req) =>
      path(req) === '/api/audit-logs'
        ? {
            body: {
              data: [
                {
                  id: 9,
                  source: 'security',
                  user_id: 40,
                  ip: '203.0.113.7',
                  user_name: 'Robin Ash',
                  user_email: 'robin@example.test',
                  action: 'created',
                  subject: 'SaleInvoice',
                  subject_id: 4,
                  summary: 'Invoice 1001 created',
                  metadata: { invoice_number: '1001' },
                  created_at: '2026-12-10T10:00:00.000Z',
                },
              ],
              pagination: { total: 41, page: 2, page_size: 20 },
            },
          }
        : undefined,
    );
    const page = await E.auditLogs({
      page: 2,
      pageSize: 20,
      from: '2026-12-01',
      to: '2026-12-14',
      userId: 40,
      subject: 'SaleInvoice',
    });
    expect(page).toMatchObject({ total: 41, page: 2, pageSize: 20 });
    expect(page.rows[0]).toMatchObject({
      id: 'security-9',
      userId: 40,
      ip: '203.0.113.7',
      userName: 'Robin Ash',
      subject: 'SaleInvoice',
      subjectId: 4,
      summary: 'Invoice 1001 created',
    });
    const search = new URLSearchParams(calls[0]!.search);
    expect(Object.fromEntries(search)).toEqual({
      page: '2',
      page_size: '20',
      from: '2026-12-01',
      to: '2026-12-14',
      user_id: '40',
      subject: 'SaleInvoice',
    });
  });

  it('reads the audit filter options', async () => {
    stubEngine((req) =>
      path(req) === '/api/audit-logs/filter-options'
        ? {
            body: {
              subjects: [{ key: 'Bill', label: 'Bill' }],
              actions: [{ key: 'created', label: 'Created' }],
            },
          }
        : undefined,
    );
    expect(await E.auditFilterOptions()).toEqual({
      subjects: [{ key: 'Bill', label: 'Bill' }],
      actions: [{ key: 'created', label: 'Created' }],
    });
  });

  it.each([
    ['csv', 'application/csv', 'text/csv;charset=utf-8'],
    ['xlsx', 'application/xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ] as const)('exports %s with the matching Accept header and file type', async (format, accept, type) => {
    let seen = '';
    const calls = stubEngine((req) => {
      seen = req.headers.get('accept') ?? '';
      return path(req) === '/api/export' ? { body: 'Name\nA' } : undefined;
    });
    const blob = await E.exportList('customers', format);
    expect(calls[0]!.search).toBe('?resource=customers');
    expect(seen).toBe(accept);
    expect(blob.type).toBe(type);
  });
});
