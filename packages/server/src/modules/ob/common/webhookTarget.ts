/**
 * Evenbooks: rules for where outbound webhook requests may go.
 *
 * - https only; http only when the operator sets WEBHOOKS_ALLOW_HTTP=true.
 * - No credentials in the URL.
 * - The host must not be, or resolve to, a loopback, private, link-local, shared (CGNAT),
 *   multicast, reserved or otherwise non-public address. The check runs when a webhook is
 *   saved and again at connect time (see `webhookSafeLookup`), so a DNS answer that changes
 *   after the webhook is saved cannot reach an internal address.
 */
import * as dns from 'dns';
import * as net from 'net';

export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;
export const WEBHOOK_STORED_BODY_CHARS = 4 * 1024;

/** Custom header names a webhook may not set (lower case). */
const RESERVED_HEADER_NAMES = new Set([
  'host',
  'connection',
  'content-length',
  'content-type',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'expect',
  'x-webhook-signature',
]);

export function webhooksAllowHttp(env = process.env): boolean {
  return String(env.WEBHOOKS_ALLOW_HTTP ?? '').toLowerCase() === 'true';
}

function ipv4ToInt(ip: string): number {
  return ip
    .split('.')
    .reduce((acc, part) => (acc * 256 + Number(part)) >>> 0, 0);
}

const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space (CGNAT)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
];

function isBlockedIPv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) >>> 0 === (ipv4ToInt(base) & mask) >>> 0;
  });
}

/** Expands an IPv6 address into 8 16-bit groups. */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.split('%')[0].toLowerCase();
  // Trailing dotted IPv4 (e.g. ::ffff:10.0.0.1).
  const v4Match = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Match) {
    if (!net.isIPv4(v4Match[1])) return null;
    const n = ipv4ToInt(v4Match[1]);
    addr =
      addr.slice(0, -v4Match[1].length) +
      ((n >>> 16) & 0xffff).toString(16) +
      ':' +
      (n & 0xffff).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) =>
    parseInt(g, 16),
  );
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  return groups;
}

function isBlockedIPv6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  const allZeroPrefix = (n: number) => g.slice(0, n).every((x) => x === 0);
  // :: and ::1
  if (allZeroPrefix(7) && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (allZeroPrefix(5) && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isBlockedIPv4(v4);
  }
  // NAT64 64:ff9b::/96 embeds an IPv4 address
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => !x)) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isBlockedIPv4(v4);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2002) return true; // 6to4 (embeds arbitrary IPv4)
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  return false;
}

/** True when the address is not a public unicast address. */
export function isBlockedAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return isBlockedIPv4(ip);
  if (kind === 6) return isBlockedIPv6(ip);
  return true;
}

export class WebhookTargetError extends Error {}

/**
 * Checks the URL itself (no DNS). Returns the parsed URL or throws WebhookTargetError.
 */
export function parseWebhookUrl(
  raw: string,
  allowHttp = webhooksAllowHttp(),
): URL {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new WebhookTargetError('The webhook URL is not a valid URL.');
  }
  const okProtocols = allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!okProtocols.includes(url.protocol)) {
    throw new WebhookTargetError(
      allowHttp
        ? 'The webhook URL must start with https:// or http://.'
        : 'The webhook URL must start with https://.',
    );
  }
  if (url.username || url.password) {
    throw new WebhookTargetError(
      'The webhook URL must not contain a user name or password.',
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    throw new WebhookTargetError('The webhook URL has no host.');
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new WebhookTargetError(
      'The webhook URL must point to a public internet address.',
    );
  }
  if (net.isIP(host) && isBlockedAddress(host)) {
    throw new WebhookTargetError(
      'The webhook URL must point to a public internet address.',
    );
  }
  return url;
}

export type LookupAll = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const defaultLookupAll: LookupAll = (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

/**
 * Full check used when a webhook is saved: URL rules plus every resolved address must be public.
 */
export async function assertWebhookUrlAllowed(
  raw: string,
  options: { allowHttp?: boolean; lookupAll?: LookupAll } = {},
): Promise<URL> {
  const url = parseWebhookUrl(raw, options.allowHttp ?? webhooksAllowHttp());
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return url;
  let addresses: Array<{ address: string }>;
  try {
    addresses = await (options.lookupAll ?? defaultLookupAll)(host);
  } catch {
    throw new WebhookTargetError(
      'The webhook host name could not be resolved.',
    );
  }
  if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) {
    throw new WebhookTargetError(
      'The webhook URL must point to a public internet address.',
    );
  }
  return url;
}

/** Checks custom header names; throws WebhookTargetError on the first bad one. */
export function assertWebhookHeadersAllowed(
  headers: Array<{ param_name: string; param_value: string }> | undefined,
): void {
  for (const h of headers ?? []) {
    const name = String(h?.param_name ?? '').trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      throw new WebhookTargetError(`Invalid webhook header name "${name}".`);
    }
    if (RESERVED_HEADER_NAMES.has(name.toLowerCase())) {
      throw new WebhookTargetError(
        `The webhook header "${name}" is set by the system and cannot be overridden.`,
      );
    }
    if (/[\r\n\0]/.test(String(h?.param_value ?? ''))) {
      throw new WebhookTargetError(
        `The webhook header "${name}" has an invalid value.`,
      );
    }
  }
}

/** True when a custom header may be sent (used at delivery for rows saved before the check). */
export function isAllowedWebhookHeader(name: string, value: string): boolean {
  try {
    assertWebhookHeadersAllowed([{ param_name: name, param_value: value }]);
    return true;
  } catch {
    return false;
  }
}

/**
 * `lookup` for http(s) agents: resolves like dns.lookup but fails the connection when any
 * address is not public. This pins the check to the address actually connected to.
 */
export function webhookSafeLookup(
  hostname: string,
  options: dns.LookupOptions | number | undefined,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number,
  ) => void,
): void {
  const opts: dns.LookupOptions =
    typeof options === 'number' ? { family: options } : { ...(options ?? {}) };
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as dns.LookupAddress[];
    if (!list.length || list.some((a) => isBlockedAddress(a.address))) {
      const blocked: NodeJS.ErrnoException = new Error(
        'Webhook target resolves to a non-public address.',
      );
      blocked.code = 'EWEBHOOKBLOCKED';
      return callback(blocked, '', 0);
    }
    if (opts.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/** Keeps at most WEBHOOK_STORED_BODY_CHARS of a response body for the deliveries log. */
export function truncateStoredBody(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  let text: string;
  if (typeof body === 'string') text = body;
  else if (Buffer.isBuffer(body)) text = body.toString('utf8');
  else {
    try {
      text = JSON.stringify(body);
    } catch {
      text = String(body);
    }
  }
  return text.length > WEBHOOK_STORED_BODY_CHARS
    ? text.slice(0, WEBHOOK_STORED_BODY_CHARS)
    : text;
}
