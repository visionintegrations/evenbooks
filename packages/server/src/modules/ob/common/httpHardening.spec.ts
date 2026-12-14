import {
  API_CSP,
  HSTS_VALUE,
  parseTrustProxy,
  PDF_SOURCE_CSP,
  securityHeadersMiddleware,
} from './httpHardening';

const run = (path: string, secure = false) => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };
  const next = jest.fn();
  securityHeadersMiddleware(
    { path, url: path, secure } as any,
    res as any,
    next,
  );
  expect(next).toHaveBeenCalled();
  return headers;
};

describe('httpHardening', () => {
  describe('parseTrustProxy', () => {
    it.each([undefined, '', '0', 'false', 'FALSE'])(
      'trusts no proxy for %j',
      (raw) => {
        expect(parseTrustProxy(raw)).toBe(false);
      },
    );

    it('uses a hop count', () => {
      expect(parseTrustProxy('1')).toBe(1);
      expect(parseTrustProxy(' 2 ')).toBe(2);
    });

    it('passes an address list through', () => {
      expect(parseTrustProxy('loopback, uniquelocal')).toBe(
        'loopback, uniquelocal',
      );
    });

    it('refuses trusting every hop', () => {
      expect(() => parseTrustProxy('true')).toThrow(/TRUST_PROXY/);
    });
  });

  describe('securityHeadersMiddleware', () => {
    it('sets the common headers and a strict CSP on API responses', () => {
      const headers = run('/api/accounts');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Referrer-Policy']).toBe(
        'strict-origin-when-cross-origin',
      );
      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(headers['Content-Security-Policy']).toBe(API_CSP);
      expect(headers['Strict-Transport-Security']).toBeUndefined();
    });

    it('blocks scripts and frames in the HTML the PDF renderer loads', () => {
      const headers = run('/public/pdf/document-print-x.html');
      expect(headers['Content-Security-Policy']).toBe(PDF_SOURCE_CSP);
      expect(PDF_SOURCE_CSP).toContain("script-src 'none'");
      expect(PDF_SOURCE_CSP).toContain("frame-src 'none'");
      expect(PDF_SOURCE_CSP).not.toContain('style-src');
    });

    it('leaves other paths (Swagger UI) without a CSP', () => {
      expect(run('/swagger')['Content-Security-Policy']).toBeUndefined();
    });

    it('sends HSTS only over TLS', () => {
      expect(run('/api/x', true)['Strict-Transport-Security']).toBe(HSTS_VALUE);
    });
  });
});
