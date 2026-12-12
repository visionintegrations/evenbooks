import { lastValueFrom, of } from 'rxjs';
import {
  parseBulkIds,
  parseDocumentId,
  PostedDocumentGuardInterceptor,
} from './PostedDocumentGuard.interceptor';

function ctx(req: any): any {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  };
}

function build(rows: Record<number, any>, voided: number[] = []) {
  const knex: any = (table: string) => ({
    where: (c: any, id?: number) => ({
      first: async () =>
        table === 'obDocumentVoids'
          ? voided.includes(c.documentId)
            ? { id: 1 }
            : undefined
          : rows[id],
    }),
    whereIn: async (_c: string, ids: number[]) =>
      ids.map((i) => rows[i]).filter(Boolean),
  });
  const handler = { handle: jest.fn(() => of({ ok: true })) };
  return {
    interceptor: new PostedDocumentGuardInterceptor(() => knex),
    handler,
  };
}

describe('id parsing (A1)', () => {
  it('accepts canonical ids only', () => {
    expect(parseDocumentId('42')).toBe(42);
    expect(parseDocumentId(7)).toBe(7);
    for (const bad of [
      '',
      '1e3',
      '0x10',
      ' 5',
      '5 ',
      '-1',
      '1.0',
      'abc',
      null,
      undefined,
      {},
      '99999999999999999999',
    ]) {
      expect(() => parseDocumentId(bad)).toThrow(
        expect.objectContaining({ errorType: 'INVALID_DOCUMENT_ID' }),
      );
    }
  });
  it('requires a non-empty array of canonical ids', () => {
    expect(parseBulkIds(['1', 2])).toEqual([1, 2]);
    expect(() => parseBulkIds([])).toThrow();
    expect(() => parseBulkIds('1,2')).toThrow();
    expect(() => parseBulkIds([1, 'x'])).toThrow();
  });
});

describe('PostedDocumentGuardInterceptor (A1)', () => {
  const posted = { id: 5, deliveredAt: '2026-01-01' };
  const draft = { id: 6, deliveredAt: null };

  it('fails closed (400) on a non-integer id instead of passing through', async () => {
    const { interceptor, handler } = build({ 5: posted });
    const req = {
      method: 'DELETE',
      route: { path: '/api/sale-invoices/:id' },
      params: { id: '5abc' },
    };
    await expect(
      interceptor.intercept(ctx(req), handler),
    ).rejects.toMatchObject({
      errorType: 'INVALID_DOCUMENT_ID',
    });
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('normalises the route param to the id it checked', async () => {
    const { interceptor, handler } = build({ 6: draft });
    const req = {
      method: 'DELETE',
      route: { path: '/api/sale-invoices/:id' },
      params: { id: '006' },
    };
    await interceptor.intercept(ctx(req), handler);
    expect(req.params.id).toBe('6');
    expect(handler.handle).toHaveBeenCalled();
  });

  it('refuses deleting a posted document and editing a voided one', async () => {
    const { interceptor, handler } = build({ 5: posted, 6: draft }, [6]);
    await expect(
      interceptor.intercept(
        ctx({
          method: 'DELETE',
          route: { path: '/api/sale-invoices/:id' },
          params: { id: '5' },
        }),
        handler,
      ),
    ).rejects.toMatchObject({ errorType: 'POSTED_DOCUMENT_CANNOT_BE_DELETED' });
    await expect(
      interceptor.intercept(
        ctx({
          method: 'PUT',
          route: { path: '/api/sale-invoices/:id' },
          params: { id: '6' },
        }),
        handler,
      ),
    ).rejects.toMatchObject({ errorType: 'DOCUMENT_VOIDED' });
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('fails closed on malformed bulk ids and normalises valid ones', async () => {
    const { interceptor, handler } = build({ 6: draft });
    await expect(
      interceptor.intercept(
        ctx({
          method: 'POST',
          route: { path: '/api/sale-invoices/bulk-delete' },
          body: { ids: ['6', '6x'] },
        }),
        handler,
      ),
    ).rejects.toMatchObject({ errorType: 'INVALID_DOCUMENT_ID' });
    const req = {
      method: 'POST',
      route: { path: '/api/sale-invoices/bulk-delete' },
      body: { ids: ['6'] },
    };
    await interceptor.intercept(ctx(req), handler);
    expect(req.body.ids).toEqual([6]);
  });

  it('bulk-delete with skip_undeletable drops posted ids', async () => {
    const { interceptor, handler } = build({ 5: posted, 6: draft });
    const req = {
      method: 'POST',
      route: { path: '/api/sale-invoices/bulk-delete' },
      body: { ids: [5, 6], skip_undeletable: true },
    };
    const out = await interceptor.intercept(ctx(req), handler);
    await lastValueFrom(out);
    expect(req.body.ids).toEqual([6]);
  });
});
