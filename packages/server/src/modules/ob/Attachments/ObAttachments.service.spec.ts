import { Readable } from 'node:stream';
import {
  ObAttachmentsService,
  STORAGE_STATUS_TTL_MS,
} from './ObAttachments.service';
import { getAttachableModelsMap } from '@/modules/Attachments/decorators/InjectAttachable.decorator';

/** A tiny objection-like query stub over arrays (where/whereIn/findOne/findById/findByIds/insert/delete). */
function table(rows: Record<string, any>[]) {
  const query = () => {
    let filters: ((r: any) => boolean)[] = [];
    const run = () => rows.filter((r) => filters.every((f) => f(r)));
    const q: any = {
      where: (k: string, v: unknown) => (
        (filters = [...filters, (r) => r[k] === v]), q
      ),
      whereIn: (k: string, vs: unknown[]) => (
        (filters = [...filters, (r) => vs.includes(r[k])]), q
      ),
      findOne: async (k: string, v: unknown) => rows.find((r) => r[k] === v),
      findById: async (id: number) => rows.find((r) => r.id === id),
      findByIds: async (ids: number[]) =>
        rows.filter((r) => ids.includes(r.id)),
      insert: async (row: any) => (rows.push(row), row),
      delete: async () => {
        const gone = run();
        gone.forEach((g) => rows.splice(rows.indexOf(g), 1));
        return gone.length;
      },
      then: (ok: any, err: any) => Promise.resolve(run()).then(ok, err),
    };
    return q;
  };
  return () => ({ query });
}

function setup(
  s3Send: jest.Mock = jest.fn(async () => ({})),
  getAttachment: Record<string, any> = {},
) {
  const documents = [
    {
      id: 1,
      key: 'org/a',
      originName: 'a.pdf',
      size: 5,
      mimeType: 'application/pdf',
      createdAt: null,
    },
    {
      id: 2,
      key: 'org/b',
      originName: 'b.png',
      size: 7,
      mimeType: 'image/png',
      createdAt: null,
    },
  ];
  const links: Record<string, any>[] = [
    { documentId: 1, modelRef: 'Expense', modelId: 4 },
  ];
  const records: Record<string, Record<string, any>[]> = {
    Expense: [{ id: 4, referenceNo: 'EXP-4' }],
    Customer: [
      { id: 10, displayName: 'Ada', contactService: 'customer' },
      { id: 11, displayName: 'Supply Co', contactService: 'vendor' },
    ],
  };
  const moduleRef = { get: (ref: string) => table(records[ref] ?? []) };
  const config = {
    get: () => ({
      bucket: 'b',
      accessKeyId: 'k',
      secretAccessKey: 's',
      endpoint: 'e',
    }),
  };
  const deleteAttachment = { delete: jest.fn(async () => undefined) };
  const svc = new ObAttachmentsService(
    moduleRef as any,
    config as any,
    getAttachment as any,
    deleteAttachment as any,
    table(documents) as any,
    table(links) as any,
    { send: s3Send } as any,
  );
  return { svc, links, deleteAttachment, s3Send };
}

describe('ObAttachmentsService (M8 P7)', () => {
  it('registers Customer and Vendor as attachable on start', () => {
    setup().svc.onModuleInit();
    expect(getAttachableModelsMap().get('Customer')).toBe(true);
    expect(getAttachableModelsMap().get('Vendor')).toBe(true);
  });

  it('reports storage configured only when the bucket answers HeadBucket, cached briefly', async () => {
    const { svc, s3Send } = setup();
    expect(await svc.status()).toEqual({ configured: true });
    expect(await svc.status()).toEqual({ configured: true });
    expect(s3Send).toHaveBeenCalledTimes(1);
    expect(s3Send.mock.calls[0][0].input).toEqual({ Bucket: 'b' });
  });

  it('reports storage not configured when the bucket is unreachable, and probes again after the TTL', async () => {
    const s3Send = jest.fn(async (): Promise<unknown> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:9000');
    });
    const { svc } = setup(s3Send);
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      expect(await svc.status()).toEqual({ configured: false });
      now.mockReturnValue(1_000 + STORAGE_STATUS_TTL_MS + 1);
      s3Send.mockImplementation(async () => ({}));
      expect(await svc.status()).toEqual({ configured: true });
      expect(s3Send).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('rejects a record filter without a modelId instead of querying NaN', async () => {
    await expect(
      setup().svc.list({ modelRef: 'Expense' }),
    ).rejects.toMatchObject({ errorType: 'ATTACHMENT_RECORD_NOT_FOUND' });
  });

  it('lists every file with labelled links, or one record’s files', async () => {
    const { svc } = setup();
    const all = await svc.list();
    expect(all.data.map((a) => [a.key, a.links])).toEqual([
      ['org/b', []],
      ['org/a', [{ modelRef: 'Expense', modelId: 4, label: 'EXP-4' }]],
    ]);
    const one = await svc.list({ modelRef: 'Expense', modelId: 4 });
    expect(one.data.map((a) => a.key)).toEqual(['org/a']);
    const none = await svc.list({ modelRef: 'Expense', modelId: 99 });
    expect(none.data).toEqual([]);
  });

  it('links a file to a customer, refuses duplicates and the wrong contact kind', async () => {
    const { svc, links } = setup();
    await svc.link('org/b', 'Customer', 10);
    expect(links).toContainEqual({
      modelRef: 'Customer',
      modelId: 10,
      documentId: 2,
    });
    await expect(svc.link('org/b', 'Customer', 10)).rejects.toMatchObject({
      errorType: 'ATTACHMENT_ALREADY_LINKED',
    });
    await expect(svc.link('org/b', 'Customer', 11)).rejects.toMatchObject({
      errorType: 'ATTACHMENT_RECORD_NOT_FOUND',
    });
    await expect(svc.link('org/zz', 'Customer', 10)).rejects.toMatchObject({
      errorType: 'ATTACHMENT_NOT_FOUND',
    });
    await expect(svc.link('org/b', 'Item', 1)).rejects.toMatchObject({
      errorType: 'ATTACHMENT_MODEL_INVALID',
    });
  });

  it('unlinks one link and keeps the file; deletes through the engine', async () => {
    const { svc, links, deleteAttachment } = setup();
    expect(await svc.unlink('org/a', 'Expense', 4)).toMatchObject({
      unlinked: 1,
    });
    expect(links).toEqual([]);
    expect(await svc.unlink('org/a', 'Expense', 4)).toMatchObject({
      unlinked: 0,
    });
    await svc.delete('org/a');
    expect(deleteAttachment.delete).toHaveBeenCalledWith('org/a');
    await expect(svc.delete('nope')).rejects.toMatchObject({
      errorType: 'ATTACHMENT_NOT_FOUND',
    });
  });

  it('streams a stored file without reading it into memory', async () => {
    const body = Readable.from([Buffer.from('%PDF')]);
    const transformToByteArray = jest.fn();
    Object.assign(body, { transformToByteArray });
    const getAttachment = {
      getAttachment: jest.fn(async () => ({
        Body: body,
        ContentType: 'text/html',
        ContentLength: 4,
      })),
    };
    const { svc } = setup(undefined, getAttachment);
    const file = await svc.file('org/a');
    expect(file).toMatchObject({
      name: 'a.pdf',
      contentType: 'application/pdf',
      contentLength: 4,
    });
    expect(file.body).toBe(body);
    expect(transformToByteArray).not.toHaveBeenCalled();
  });

  it('refuses a key with no document in this organization before reading storage', async () => {
    const getAttachment = { getAttachment: jest.fn() };
    const { svc } = setup(undefined, getAttachment);
    await expect(svc.file('other-org/x')).rejects.toMatchObject({
      errorType: 'ATTACHMENT_NOT_FOUND',
    });
    expect(getAttachment.getAttachment).not.toHaveBeenCalled();
  });
});
