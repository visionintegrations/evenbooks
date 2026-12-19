import {
  parseAllowedIps,
  parseSystemAdminSettings,
} from './SystemAdmin.settings';

const VALID = {
  SYSTEM_ADMIN_EMAILS: '12:Admin@Example.com, 15:second@example.com',
  SYSTEM_ADMIN_HOST: 'Admin.Example.com',
  SYSTEM_ADMIN_ALLOWED_IPS: '203.0.113.7/32, 2001:db8:1::/48',
};
const parse = (change: Record<string, unknown> = {}) =>
  parseSystemAdminSettings((name) => ({ ...VALID, ...change })[name]);

describe('system admin settings', () => {
  it('accepts valid settings and ignores letter case', () => {
    const { settings, empty, malformed } = parse();
    expect([...settings!.admins]).toEqual([
      [12, 'admin@example.com'],
      [15, 'second@example.com'],
    ]);
    expect(settings!.host).toBe('admin.example.com');
    expect(empty).toEqual([]);
    expect(malformed).toEqual([]);
  });

  it.each(Object.keys(VALID))('%s empty keeps the API off', (name) => {
    for (const value of [undefined, '', '  ']) {
      expect(parse({ [name]: value })).toEqual({
        settings: null,
        empty: [name],
        malformed: [],
      });
    }
  });

  it.each([
    ['SYSTEM_ADMIN_EMAILS', 'admin@example.com'],
    ['SYSTEM_ADMIN_EMAILS', '12'],
    ['SYSTEM_ADMIN_EMAILS', '0:admin@example.com'],
    ['SYSTEM_ADMIN_EMAILS', '12:admin@example.com,'],
    ['SYSTEM_ADMIN_EMAILS', '12:admin@example.com,12:other@example.com'],
    ['SYSTEM_ADMIN_EMAILS', '12:admin'],
    ['SYSTEM_ADMIN_EMAILS', '99999999999999999999:admin@example.com'],
    ['SYSTEM_ADMIN_HOST', 'https://admin.example.com'],
    ['SYSTEM_ADMIN_HOST', 'admin.example.com/'],
    ['SYSTEM_ADMIN_HOST', 'admin.example.com,other.example.com'],
    ['SYSTEM_ADMIN_HOST', '*.example.com'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', 'anything'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113.7/32,'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113.7/32,nope'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113.7/33'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113.7/'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113.7/-1'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '203.0.113/24'],
    ['SYSTEM_ADMIN_ALLOWED_IPS', '2001:db8::/129'],
  ])('%s = "%s" is malformed', (name, value) => {
    expect(parse({ [name]: value })).toEqual({
      settings: null,
      empty: [],
      malformed: [name],
    });
  });
});

describe('allowed IP ranges', () => {
  const check = (ranges: string, ip: unknown) => parseAllowedIps(ranges)!(ip);

  it.each([
    // Host bits set: the range is the network the address is in.
    ['203.0.113.77/24', '203.0.113.1', true],
    ['203.0.113.77/24', '203.0.113.255', true],
    ['203.0.113.77/24', '203.0.114.1', false],
    ['203.0.113.77/24', '203.0.112.255', false],
    ['203.0.113.130/25', '203.0.113.127', false],
    ['203.0.113.130/25', '203.0.113.128', true],
    // A bare address is that address only.
    ['203.0.113.7', '203.0.113.7', true],
    ['203.0.113.7', '203.0.113.8', false],
    ['2001:db8::7', '2001:db8::7', true],
    ['2001:db8::7', '2001:db8::8', false],
    // IPv6, in any spelling.
    ['2001:db8:1::/48', '2001:db8:1:ffff::1', true],
    ['2001:db8:1::/48', '2001:0DB8:0001:0000:0000:0000:0000:0001', true],
    ['2001:db8:1::/48', '2001:db8:2::1', false],
    ['2001:db8:1::5/48', '2001:db8:1::1', true],
    // IPv4-mapped IPv6 is the IPv4 address, in the list and in the request.
    ['203.0.113.0/24', '::ffff:203.0.113.9', true],
    ['203.0.113.0/24', '::ffff:cb00:7109', true],
    ['203.0.113.0/24', '::ffff:198.51.100.9', false],
    ['::ffff:203.0.113.0/120', '203.0.113.9', true],
    ['::ffff:203.0.113.0/120', '203.0.114.9', false],
    ['::ffff:203.0.113.7', '203.0.113.7', true],
    // The families never match each other.
    ['2001:db8:1::/48', '203.0.113.7', false],
    ['203.0.113.7/32', '2001:db8:1::1', false],
  ])('%s and %s: %s', (ranges, ip, expected) => {
    expect(check(ranges, ip)).toBe(expected);
  });

  it.each([undefined, null, '', 'unknown', '203.0.113.7, 10.0.0.1', 7])(
    'a request address of %p never matches',
    (ip) => {
      expect(check('203.0.113.7,2001:db8::/32', ip)).toBe(false);
    },
  );

  it.each([
    '0.0.0.0/0',
    '203.0.113.7/0',
    '::/0',
    '2001:db8::/0',
    '::ffff:0.0.0.0/96',
    '203.0.113.7/32,0.0.0.0/0',
  ])('%s is not accepted', (ranges) => {
    expect(parseAllowedIps(ranges)).toBeNull();
  });
});
