import {
  assertWebhookHeadersAllowed,
  assertWebhookUrlAllowed,
  isBlockedAddress,
  parseWebhookUrl,
  truncateStoredBody,
  webhookSafeLookup,
  WEBHOOK_STORED_BODY_CHARS,
  WebhookTargetError,
} from './webhookTarget';

const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];

describe('webhookTarget', () => {
  describe('isBlockedAddress', () => {
    it.each([
      '127.0.0.1',
      '10.0.0.1',
      '172.16.5.4',
      '172.31.255.255',
      '192.168.1.10',
      '169.254.10.10',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      'ff02::1',
      '64:ff9b::a00:1',
      '64:ff9b::808:808',
      '64:ff9b:1::1',
      '2002:808:808::1',
      '2001:0:1234::1',
      '2001:2::1',
      '2001:db8::1',
      '3fff::1',
      '::ffff:808:808',
      '::ffff:0:808:808',
      '::808:808',
      'fec0::1',
      '100::1',
      'not-an-ip',
    ])('refuses non-public address %s', (ip) => {
      expect(isBlockedAddress(ip)).toBe(true);
    });

    it.each([
      '93.184.215.14',
      '8.8.8.8',
      '172.32.0.1',
      '2606:4700::1111',
      '2a00:1450::1',
      '2001:4860::8888',
    ])('allows public address %s', (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    });
  });

  describe('parseWebhookUrl', () => {
    it('accepts an https URL', () => {
      expect(parseWebhookUrl('https://hooks.example.com/x', false).host).toBe(
        'hooks.example.com',
      );
    });

    it('refuses http unless allowed', () => {
      expect(() => parseWebhookUrl('http://hooks.example.com', false)).toThrow(
        WebhookTargetError,
      );
      expect(parseWebhookUrl('http://hooks.example.com', true).protocol).toBe(
        'http:',
      );
    });

    it.each([
      'ftp://hooks.example.com/',
      'file:///tmp/hook.txt',
      'data:text/plain,hello',
      'not a url',
      'https://user:pw@hooks.example.com/',
      'https://localhost/x',
      'https://app.localhost/x',
      'https://10.0.0.1/x',
      'https://[::1]/x',
      'https://[::ffff:10.0.0.1]/x',
      'https://127.1/x',
      'https://0x7f000001/x',
    ])('refuses %s', (url) => {
      expect(() => parseWebhookUrl(url, true)).toThrow(WebhookTargetError);
    });
  });

  describe('assertWebhookUrlAllowed', () => {
    it('accepts a host that resolves to public addresses', async () => {
      await expect(
        assertWebhookUrlAllowed('https://hooks.example.com/in', {
          allowHttp: false,
          lookupAll: publicLookup,
        }),
      ).resolves.toBeInstanceOf(URL);
    });

    it('refuses private network webhook targets after resolution', async () => {
      await expect(
        assertWebhookUrlAllowed('https://hooks.example.com/in', {
          allowHttp: false,
          lookupAll: async () => [
            { address: '93.184.215.14', family: 4 },
            { address: '10.0.0.1', family: 4 },
          ],
        }),
      ).rejects.toThrow(WebhookTargetError);
    });

    it('refuses a host that does not resolve', async () => {
      await expect(
        assertWebhookUrlAllowed('https://hooks.example.com/in', {
          allowHttp: false,
          lookupAll: async () => {
            throw new Error('ENOTFOUND');
          },
        }),
      ).rejects.toThrow(WebhookTargetError);
    });
  });

  describe('assertWebhookHeadersAllowed', () => {
    it('allows ordinary custom headers', () => {
      expect(() =>
        assertWebhookHeadersAllowed([
          { param_name: 'X-Api-Key', param_value: 'abc' },
        ]),
      ).not.toThrow();
    });

    it.each([
      'Host',
      'content-length',
      'Transfer-Encoding',
      'X-Webhook-Signature',
      'bad name',
    ])('refuses header %s', (name) => {
      expect(() =>
        assertWebhookHeadersAllowed([{ param_name: name, param_value: 'v' }]),
      ).toThrow(WebhookTargetError);
    });

    it('refuses header values with line breaks', () => {
      expect(() =>
        assertWebhookHeadersAllowed([
          { param_name: 'X-A', param_value: 'a\r\nX-B: b' },
        ]),
      ).toThrow(WebhookTargetError);
    });
  });

  describe('webhookSafeLookup', () => {
    it('fails the connection for a host that resolves to loopback', (done) => {
      webhookSafeLookup('localhost', {}, (err) => {
        expect(err).toBeTruthy();
        expect(err?.code).toBe('EWEBHOOKBLOCKED');
        done();
      });
    });
  });

  describe('truncateStoredBody', () => {
    it('keeps at most the stored body limit', () => {
      const out = truncateStoredBody('x'.repeat(WEBHOOK_STORED_BODY_CHARS * 3));
      expect(out).toHaveLength(WEBHOOK_STORED_BODY_CHARS);
    });

    it('serialises objects and passes null through', () => {
      expect(truncateStoredBody({ ok: true })).toBe('{"ok":true}');
      expect(truncateStoredBody(null)).toBeNull();
    });
  });
});
