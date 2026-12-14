import { HttpStatus } from '@nestjs/common';
import { GotenbergError, GotenbergUtils } from './GotenbergUtils';

/** Evenbooks M7e (B2): a Gotenberg error never becomes a "PDF". */
const post = jest.fn();
let axiosConfig: any;
jest.mock('axios', () => ({
  Axios: jest.fn().mockImplementation((config: any) => {
    axiosConfig = config;
    return {
      post: (...args: unknown[]) => {
        const res = post(...args);
        return Promise.resolve(res).then((r: any) => {
          if (r && config.validateStatus && !config.validateStatus(r.status)) {
            const err: any = new Error(
              `Request failed with status ${r.status}`,
            );
            err.response = r;
            throw err;
          }
          return r;
        });
      },
    };
  }),
}));

const form: any = {
  getHeaders: () => ({ 'content-type': 'multipart/form-data' }),
};

describe('GotenbergUtils.fetch (M7e B2)', () => {
  beforeEach(() => {
    post.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('returns the PDF buffer on a 2xx', async () => {
    const pdf = Buffer.from('%PDF-1.7 ...');
    post.mockReturnValue({ status: 200, data: pdf });
    await expect(GotenbergUtils.fetch('http://g/forms', form)).resolves.toBe(
      pdf,
    );
    expect(axiosConfig.validateStatus(200)).toBe(true);
    expect(axiosConfig.validateStatus(500)).toBe(false);
  });

  it('throws a 503 PDF_SERVICE_UNAVAILABLE on a Gotenberg 500 instead of returning its error body', async () => {
    post.mockReturnValue({ status: 500, data: Buffer.from('Internal error') });
    const err = await GotenbergUtils.fetch('http://g/forms', form).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(GotenbergError);
    expect(err).toMatchObject({
      errorType: 'PDF_SERVICE_UNAVAILABLE',
      httpStatus: HttpStatus.SERVICE_UNAVAILABLE,
    });
  });

  it('throws the same error when Gotenberg is unreachable (ECONNREFUSED)', async () => {
    post.mockImplementation(() => {
      const e: any = new Error('connect ECONNREFUSED 127.0.0.1:3000');
      e.code = 'ECONNREFUSED';
      throw e;
    });
    await expect(
      GotenbergUtils.fetch('http://g/forms', form),
    ).rejects.toMatchObject({
      errorType: 'PDF_SERVICE_UNAVAILABLE',
    });
  });
});
