import { PassThrough, Readable } from 'node:stream';
import { ObAttachmentsController } from './ObAttachments.controller';

/** A writable stand-in for the Express response that records headers and body. */
const fakeResponse = () => {
  const res: any = new PassThrough();
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  res.set = (field: string, value: string) => {
    headers[field.toLowerCase()] = String(value);
    return res;
  };
  res.setHeader = (field: string, value: string) => res.set(field, value);
  res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
  return { res, headers, body: () => Buffer.concat(chunks).toString('utf8') };
};

describe('ObAttachmentsController file download', () => {
  const download = async (file: Record<string, any>) => {
    const service = { file: jest.fn(async () => file) } as any;
    const controller = new ObAttachmentsController(service);
    const out = fakeResponse();
    await controller.file({ key: 'org/key' } as any, out.res);
    return { ...out, service };
  };

  it('streams the file as a download under its original name', async () => {
    const { headers, body, service } = await download({
      name: 'Março "Q1".txt',
      contentType: 'text/plain',
      contentLength: 11,
      body: Readable.from([Buffer.from('hello '), Buffer.from('world')]),
    });
    expect(service.file).toHaveBeenCalledWith('org/key');
    expect(headers['content-disposition']).toBe(
      `attachment; filename="Mar_o _Q1_.txt"; filename*=UTF-8''Mar%C3%A7o%20%22Q1%22.txt`,
    );
    expect(headers['content-type']).toBe('text/plain');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-length']).toBe('11');
    expect(body()).toBe('hello world');
  });

  it('omits Content-Length when storage does not report one', async () => {
    const { headers, body } = await download({
      name: 'a.pdf',
      contentType: 'application/pdf',
      body: Readable.from(['x']),
    });
    expect(headers['content-length']).toBeUndefined();
    expect(body()).toBe('x');
  });
});
