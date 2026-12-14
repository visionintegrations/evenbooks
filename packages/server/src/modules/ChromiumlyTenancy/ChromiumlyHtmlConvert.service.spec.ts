import { ChromiumlyHtmlConvert } from './ChromiumlyHtmlConvert.service';
import { UrlConverter } from '@/libs/chromiumly/UrlConvert';

jest.mock('@/libs/chromiumly/UrlConvert');

describe('ChromiumlyHtmlConvert.convert', () => {
  const convertMock = UrlConverter.prototype.convert as jest.Mock;

  const makeService = (cleanup: () => Promise<void>) => {
    const service = new ChromiumlyHtmlConvert((() => ({})) as any);
    jest
      .spyOn(service, 'writeTempHtmlFile')
      .mockResolvedValue(['document-print-test.html', cleanup]);
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
    return service;
  };

  afterEach(() => jest.clearAllMocks());

  it('keeps the conversion error when the cleanup also fails', async () => {
    convertMock.mockRejectedValue(new Error('conversion failed'));
    const service = makeService(() => Promise.reject(new Error('cleanup')));
    await expect(service.convert('<p>x</p>')).rejects.toThrow(
      'conversion failed',
    );
    expect((service as any).logger.warn).toHaveBeenCalled();
  });

  it('returns the PDF when the cleanup fails', async () => {
    const pdf = Buffer.from('pdf');
    convertMock.mockResolvedValue(pdf);
    const service = makeService(() => Promise.reject(new Error('cleanup')));
    await expect(service.convert('<p>x</p>')).resolves.toBe(pdf);
  });
});
