import type { SystemCompany, SystemCompanyState, SystemStatus } from '@/data/engine/system-admin';

/** A backup older than this is out of date, whatever its last result was. */
export const BACKUP_STALE_HOURS = 48;
export const PAGE_SIZE = 25;

export type BackupLabel = 'Succeeded' | 'Failed' | 'Out of date' | 'Unknown';

export function backupLabel(b: SystemStatus['lastBackup'], now: number = Date.now()): BackupLabel {
  if (b.result === 'unknown' || !b.finishedAt) return 'Unknown';
  const t = Date.parse(b.finishedAt);
  if (Number.isNaN(t)) return 'Unknown';
  if (b.result === 'failed') return 'Failed';
  return now - t > BACKUP_STALE_HOURS * 3600_000 ? 'Out of date' : 'Succeeded';
}

export const STATE_LABEL: Record<SystemCompanyState, string> = {
  active: 'Active',
  inactive: 'Inactive',
  deleting: 'Being deleted',
  building: 'Being set up',
  not_set_up: 'Not set up',
};

export function dateTime(iso: string | null, empty = 'Unknown', withZone = false): string {
  if (!iso) return empty;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return empty;
  return d.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: withZone ? 'long' : 'short',
  });
}

export function fileSize(bytes: number | null): string {
  if (bytes === null) return 'Unknown';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return i === 0 ? `${n} bytes` : `${n.toFixed(1)} ${units[i]}`;
}

export type SortKey = 'name' | 'createdAt' | 'memberCount' | 'lastSignInAt' | 'state';
export interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export function filterAndSort(rows: SystemCompany[], search: string, sort: Sort): SystemCompany[] {
  const needle = search.trim().toLowerCase();
  const kept = needle ? rows.filter((r) => (r.name ?? '').toLowerCase().includes(needle)) : rows;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const value = (r: SystemCompany): string | number | null => {
    if (sort.key === 'name') return (r.name ?? '').toLowerCase() || null;
    if (sort.key === 'createdAt' || sort.key === 'lastSignInAt') {
      const t = r[sort.key] ? Date.parse(r[sort.key]!) : NaN;
      return Number.isNaN(t) ? null : t;
    }
    if (sort.key === 'state') return (STATE_LABEL[r.state] ?? 'Unknown').toLowerCase();
    return r[sort.key];
  };
  return [...kept].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === y) return a.id - b.id;
    if (x === null) return 1; // unknown values always last
    if (y === null) return -1;
    return (x < y ? -1 : 1) * sign;
  });
}
