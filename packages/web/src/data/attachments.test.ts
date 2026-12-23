import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api/client';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import {
  attachmentsBody,
  engineAttachments,
  mapAttachments,
  sampleAttachments,
  unlinkRemoved,
} from './attachments';
import { billBody, expenseBody, mapExpenseDetail } from './engine/purchases';
import { invoiceBody, mapInvoiceDetail } from './engine/invoices';

const noDims = { classes: { enabled: false, perTransaction: false }, locations: { enabled: false } } as never;

describe('attachments wire shape (M8 P7)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setSession(null);
  });

  it('maps detail attachments and sends keys only when the form manages them', () => {
    expect(
      mapAttachments([
        { key: 'org/1', originName: 'r.pdf', size: '12', mimeType: 'application/pdf' },
        { key: '' } as never,
      ]),
    ).toEqual([
      { key: 'org/1', name: 'r.pdf', size: 12, mimeType: 'application/pdf', uploadedAt: null, links: [] },
    ]);
    expect(attachmentsBody(undefined)).toEqual({});
    expect(attachmentsBody([])).toEqual({ attachments: [] });
    expect(attachmentsBody(['a', 'b'])).toEqual({ attachments: [{ key: 'a' }, { key: 'b' }] });
  });

  it('expense, bill and invoice bodies carry the attachment keys; details read them', () => {
    const exp = expenseBody(
      {
        payeeId: '',
        paymentAccountId: '1',
        paymentDate: '2026-12-01',
        refNo: '',
        memo: '',
        locationId: null,
        lines: [],
        attachments: ['k1'],
      },
      noDims,
    );
    expect(exp.attachments).toEqual([{ key: 'k1' }]);
    const noFiles = expenseBody(
      {
        payeeId: '',
        paymentAccountId: '1',
        paymentDate: '2026-12-01',
        refNo: '',
        memo: '',
        locationId: null,
        lines: [],
      },
      noDims,
    );
    expect('attachments' in noFiles).toBe(false);
    const bill = billBody(
      {
        vendorId: '2',
        billDate: '2026-12-01',
        dueDate: '2026-12-01',
        billNo: 'B-1',
        memo: '',
        locationId: null,
        categoryLines: [],
        itemLines: [],
        attachments: [],
      },
      noDims,
    );
    expect(bill.attachments).toEqual([]);
    const inv = invoiceBody({
      customerId: '3',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-01',
      invoiceNo: '',
      poNumber: '',
      message: '',
      discount: null,
      lines: [],
      attachments: ['k2'],
    });
    expect(inv.attachments).toEqual([{ key: 'k2' }]);
    expect(
      mapInvoiceDetail({
        id: 1,
        customerId: 3,
        invoiceDate: '2026-12-01',
        dueDate: '2026-12-01',
        attachments: [{ key: 'k2', originName: 'x.png' }],
      }).attachments,
    ).toMatchObject([{ key: 'k2', name: 'x.png' }]);
    expect(
      mapExpenseDetail(
        { id: 1, paymentDate: '2026-12-01', paymentAccountId: 1, categories: [], attachments: null } as never,
        noDims,
        new Map(),
      ).attachments,
    ).toEqual([]);
  });

  it('lists, links, unlinks, deletes and downloads through ob/attachments with the key in query or body', async () => {
    const calls = stubEngine((req) => {
      const path = new URL(req.url).pathname;
      if (path === '/api/ob/attachments' && req.method === 'GET')
        return {
          body: {
            data: [
              {
                key: 'org/1',
                origin_name: 'r.pdf',
                size: 12,
                mime_type: 'application/pdf',
                created_at: '2026-12-01T10:00:00.000Z',
                links: [{ model_ref: 'Customer', model_id: 5, label: 'Smith Wedding' }],
              },
            ],
          },
        };
      if (path === '/api/ob/attachments/status') return { body: { configured: true } };
      if (path.startsWith('/api/ob/attachments')) return { body: {} };
      return undefined;
    });
    const list = await engineAttachments.list({ modelRef: 'Customer', modelId: '5' });
    expect(list).toEqual([
      {
        key: 'org/1',
        name: 'r.pdf',
        size: 12,
        mimeType: 'application/pdf',
        uploadedAt: '2026-12-01T10:00:00.000Z',
        links: [{ modelRef: 'Customer', modelId: '5', label: 'Smith Wedding' }],
      },
    ]);
    expect(await engineAttachments.status()).toEqual({ configured: true });
    await engineAttachments.link('org/1', 'Customer', '5');
    await engineAttachments.unlink('org/1', 'Vendor', '6');
    await engineAttachments.remove('org/1');
    await engineAttachments.download('org/1');
    const seen = calls.map((c) => [c.method, c.path, decodeURIComponent(c.search), c.body]);
    expect(seen).toEqual([
      ['GET', '/api/ob/attachments', '?modelRef=Customer&modelId=5', undefined],
      ['GET', '/api/ob/attachments/status', '', undefined],
      ['POST', '/api/ob/attachments/link', '', { key: 'org/1', modelRef: 'Customer', modelId: 5 }],
      ['POST', '/api/ob/attachments/unlink', '', { key: 'org/1', modelRef: 'Vendor', modelId: 6 }],
      ['DELETE', '/api/ob/attachments', '?key=org/1', undefined],
      ['GET', '/api/ob/attachments/file', '?key=org/1', undefined],
    ]);
  });

  it('uploads the file as multipart to the engine', async () => {
    let field: string | null = null;
    vi.spyOn(api, 'POST').mockImplementation((async (url: string, init: { body: FormData }) => {
      expect(url).toBe('/api/attachments');
      init.body.forEach((v, k) => {
        if (k === 'file') field = (v as File).name;
      });
      return {
        data: { data: { key: 'org/9', origin_name: 'receipt.jpg', size: 3, mime_type: 'image/jpeg' } },
        response: new Response(null, { status: 200 }),
      };
    }) as never);
    const up = await engineAttachments.upload(new File(['abc'], 'receipt.jpg', { type: 'image/jpeg' }));
    expect(field).toBe('receipt.jpg');
    expect(up).toMatchObject({
      key: 'org/9',
      name: 'receipt.jpg',
      size: 3,
      mimeType: 'image/jpeg',
      links: [],
    });
  });

  it('surfaces an upload failure as an ApiError with its status', async () => {
    vi.spyOn(api, 'POST').mockImplementation((async () => ({
      error: { statusCode: 500, message: 'Internal server error' },
      response: new Response(null, { status: 500 }),
    })) as never);
    await expect(engineAttachments.upload(new File(['abc'], 'a.txt'))).rejects.toMatchObject({ status: 500 });
  });

  it('unlinkRemoved unlinks only the keys taken off the form', async () => {
    setSession(DEMO_SESSION); // sample store
    const a = await sampleAttachments.upload(new File(['a'], 'a.txt'));
    const b = await sampleAttachments.upload(new File(['b'], 'b.txt'));
    await sampleAttachments.link(a.key, 'Expense', '1');
    await sampleAttachments.link(b.key, 'Expense', '1');
    await unlinkRemoved([a.key, b.key], [b.key], 'Expense', '1');
    expect((await sampleAttachments.list({ modelRef: 'Expense', modelId: '1' })).map((f) => f.key)).toEqual([
      b.key,
    ]);
    expect((await sampleAttachments.list()).length).toBeGreaterThanOrEqual(2);
  });
});
