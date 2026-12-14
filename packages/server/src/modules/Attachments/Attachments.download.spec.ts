import { PassThrough, Readable } from 'node:stream';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AttachmentsController } from './Attachments.controller';
import { GetAttachmentPresignedUrl } from './GetAttachmentPresignedUrl';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(async () => 'https://signed.example/url'),
}));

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

describe('AttachmentsController download', () => {
  const download = async (object: Record<string, any>) => {
    const app = { get: jest.fn(async () => object) } as any;
    const controller = new AttachmentsController(app, {} as any, {} as any);
    const out = fakeResponse();
    await controller.getAttachment(out.res, 'org/key');
    return out;
  };

  it('serves the file as a download under its original name', async () => {
    const { headers, body } = await download({
      Body: Readable.from([Buffer.from('hello '), Buffer.from('world')]),
      ContentType: 'text/plain',
      ContentLength: 11,
      originName: 'Março "Q1".txt',
    });
    expect(headers['content-disposition']).toBe(
      `attachment; filename="Mar_o _Q1_.txt"; filename*=UTF-8''Mar%C3%A7o%20%22Q1%22.txt`,
    );
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-type']).toBe('text/plain');
    expect(headers['content-length']).toBe('11');
    expect(body()).toBe('hello world');
  });

  it('streams the object body without reading it into memory first', async () => {
    const stream = Readable.from([Buffer.from('abc')]);
    const transformToByteArray = jest.fn();
    Object.assign(stream, { transformToByteArray });
    const { body } = await download({ Body: stream, ContentType: 'x/y' });
    expect(transformToByteArray).not.toHaveBeenCalled();
    expect(body()).toBe('abc');
  });

  it('falls back to a generic type and a key-based name', async () => {
    const { headers } = await download({ Body: Readable.from(['x']) });
    expect(headers['content-type']).toBe('application/octet-stream');
    expect(headers['content-disposition']).toMatch(/^attachment; filename="/);
  });
});

describe('GetAttachmentPresignedUrl', () => {
  it('signs a download disposition with the encoded original name', async () => {
    const query = {
      findOne: jest.fn().mockReturnThis(),
      throwIfNotFound: jest.fn(async () => ({
        key: 'org/key',
        originName: 'a"b\r\n€.pdf',
      })),
    };
    const documentModel = () => ({ query: () => query });
    const config = { get: () => ({ bucket: 'bucket' }) } as any;
    const service = new GetAttachmentPresignedUrl(
      config,
      documentModel as any,
      {} as any,
    );

    await expect(service.getPresignedUrl('org/key')).resolves.toBe(
      'https://signed.example/url',
    );
    const command = (getSignedUrl as jest.Mock).mock.calls[0][1];
    expect(command.input.ResponseContentDisposition).toBe(
      `attachment; filename="a_b___.pdf"; filename*=UTF-8''a%22b%0D%0A%E2%82%AC.pdf`,
    );
  });
});
