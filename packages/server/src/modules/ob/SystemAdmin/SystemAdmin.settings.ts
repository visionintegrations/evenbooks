import { BlockList, isIP, SocketAddress } from 'net';

/**
 * Evenbooks system admin: the three settings that open the API. Parsing is
 * strict: one bad entry makes the whole setting invalid, and an invalid or
 * empty setting keeps the API closed. See docs/evenbooks/SYSTEM_ADMIN.md.
 */
export const SYSTEM_ADMIN_SETTINGS = [
  'SYSTEM_ADMIN_EMAILS',
  'SYSTEM_ADMIN_HOST',
  'SYSTEM_ADMIN_ALLOWED_IPS',
] as const;

export type SystemAdminSettingName = (typeof SYSTEM_ADMIN_SETTINGS)[number];

export interface SystemAdminSettings {
  /** Lower-case email by user id. */
  admins: Map<number, string>;
  /** Lower-case `Host` header value. */
  host: string;
  isAllowedIp: (ip: unknown) => boolean;
}

const entries = (raw: string): string[] =>
  raw.split(',').map((entry) => entry.trim());

export const normalizeEmail = (email: unknown): string =>
  String(email ?? '')
    .trim()
    .toLowerCase();

/** `userId:email`, comma separated. */
export function parseAdmins(raw: string): Map<number, string> | null {
  const admins = new Map<number, string>();

  for (const entry of entries(raw)) {
    const match = /^([1-9]\d*):([^\s:@]+@[^\s:@]+)$/.exec(entry);
    const userId = Number(match?.[1]);

    if (!match || !Number.isSafeInteger(userId) || admins.has(userId)) {
      return null;
    }
    admins.set(userId, normalizeEmail(match[2]));
  }
  return admins;
}

/** A host name or IPv4 address, with a port only if browsers send one. */
export function parseHost(raw: string): string | null {
  const host = raw.trim().toLowerCase();
  const label = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';

  return new RegExp(`^${label}(?:\\.${label})*(?::\\d{1,5})?$`).test(host)
    ? host
    : null;
}

/** The address in one form: an IPv4-mapped IPv6 address becomes plain IPv4. */
function canonicalIp(
  ip: unknown,
): { address: string; family: 'ipv4' | 'ipv6'; mapped: boolean } | null {
  if (typeof ip !== 'string' || ip.includes('%')) {
    return null;
  }
  const version = isIP(ip);

  if (version === 4) {
    return { address: ip, family: 'ipv4', mapped: false };
  }
  if (version !== 6) {
    return null;
  }
  const { address } = new SocketAddress({ address: ip, family: 'ipv6' });
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);

  return mapped
    ? { address: mapped[1], family: 'ipv4', mapped: true }
    : { address, family: 'ipv6', mapped: false };
}

/**
 * A comma-separated CIDR list. A bare address means that address only. A
 * range of every address (`/0`) restricts nothing, so it is not accepted.
 */
export function parseAllowedIps(
  raw: string,
): SystemAdminSettings['isAllowedIp'] | null {
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };

  for (const entry of entries(raw)) {
    const match = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(entry);
    const ip = canonicalIp(match?.[1]);

    if (!match || !ip) {
      return null;
    }
    const bits = ip.family === 'ipv4' ? 32 : 128;
    const offset = ip.mapped ? 96 : 0;
    const prefix = match[2] === undefined ? bits : Number(match[2]) - offset;

    if (prefix < 1 || prefix > bits) {
      return null;
    }
    lists[ip.family].addSubnet(ip.address, prefix, ip.family);
  }
  return (candidate) => {
    const ip = canonicalIp(candidate);
    return !!ip && lists[ip.family].check(ip.address, ip.family);
  };
}

/**
 * The settings when all three are valid, plus the names of the empty and the
 * malformed ones.
 */
export function parseSystemAdminSettings(
  read: (name: SystemAdminSettingName) => unknown,
): {
  settings: SystemAdminSettings | null;
  empty: SystemAdminSettingName[];
  malformed: SystemAdminSettingName[];
} {
  const raw = (name: SystemAdminSettingName) => String(read(name) ?? '').trim();
  const admins = parseAdmins(raw('SYSTEM_ADMIN_EMAILS'));
  const host = parseHost(raw('SYSTEM_ADMIN_HOST'));
  const isAllowedIp = parseAllowedIps(raw('SYSTEM_ADMIN_ALLOWED_IPS'));
  const parsed = {
    SYSTEM_ADMIN_EMAILS: admins,
    SYSTEM_ADMIN_HOST: host,
    SYSTEM_ADMIN_ALLOWED_IPS: isAllowedIp,
  };
  const invalid = SYSTEM_ADMIN_SETTINGS.filter((name) => !parsed[name]);

  return {
    settings:
      admins && host && isAllowedIp ? { admins, host, isAllowedIp } : null,
    empty: invalid.filter((name) => !raw(name)),
    malformed: invalid.filter((name) => !!raw(name)),
  };
}
