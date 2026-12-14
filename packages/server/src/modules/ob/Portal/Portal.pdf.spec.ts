import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PDF_SERVICE_UNAVAILABLE, sendPdf } from './Portal.pdf';

const fakeRes = () => {
  const res: any = { headers: {}, body: undefined };
  res.set = jest.fn((h: Record<string, unknown>) =>
    Object.assign(res.headers, h),
  );
  res.send = jest.fn((b: unknown) => (res.body = b));
  return res;
};

describe('Portal sendPdf', () => {
  it('sends the PDF with its headers', () => {
    const res = fakeRes();
    const buf = Buffer.from('%PDF-1.4');
    sendPdf(res, [buf, 'INV-0001']);
    expect(res.headers['Content-Type']).toBe('application/pdf');
    expect(res.headers['Content-Length']).toBe(buf.length);
    expect(res.headers['Content-Disposition']).toBe(
      'attachment; filename="INV-0001.pdf"',
    );
    expect(res.send).toHaveBeenCalledWith(buf);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty', Buffer.alloc(0)],
    // M7e (B2): an error body that is not a PDF (e.g. Gotenberg's text or JSON error).
    ['not a PDF', Buffer.from('{"message":"Internal Server Error"}')],
  ])(
    'throws a 503 PDF_SERVICE_UNAVAILABLE when the content is %s',
    (_label, content) => {
      const res = fakeRes();
      let err: unknown;
      try {
        sendPdf(res, [content as Buffer | undefined, 'INV-0001']);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).errorType).toBe(PDF_SERVICE_UNAVAILABLE);
      expect((err as ServiceError).getStatus()).toBe(
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      expect(res.set).not.toHaveBeenCalled();
      expect(res.send).not.toHaveBeenCalled();
    },
  );
});
