import { readFile, stat } from 'fs/promises';

/**
 * The status file the backup job leaves after each run. JSON, UTF-8:
 *
 *   {
 *     "format": "evenbooks-backup-status",
 *     "format_version": 1,
 *     "result": "success",                     // or "failed"
 *     "finished_at": "2026-12-18T02:00:00Z",   // UTC, ISO 8601, with Z
 *     "size_bytes": 1048576                    // null allowed when failed
 *   }
 *
 * The writer replaces the file in one step (write a temporary file, then
 * rename). Other fields are ignored and never returned.
 */
export const BACKUP_STATUS_FORMAT = 'evenbooks-backup-status';
export const BACKUP_STATUS_FORMAT_VERSION = 1;

export interface BackupStatus {
  result: 'success' | 'failed' | 'unknown';
  finishedAt: string | null;
  sizeBytes: number | null;
}

const MAX_FILE_BYTES = 64 * 1024;
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

const unknown = (): BackupStatus => ({
  result: 'unknown',
  finishedAt: null,
  sizeBytes: null,
});

export function parseBackupStatus(
  text: string,
  now: number = Date.now(),
): BackupStatus {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return unknown();
  }
  const { result, finished_at: finishedAt, size_bytes: size } = data ?? {};
  const time =
    typeof finishedAt === 'string' && UTC_TIME.test(finishedAt)
      ? Date.parse(finishedAt)
      : NaN;
  const hasSize = Number.isSafeInteger(size) && size >= 0;

  if (
    data?.format !== BACKUP_STATUS_FORMAT ||
    data?.format_version !== BACKUP_STATUS_FORMAT_VERSION ||
    (result !== 'success' && result !== 'failed') ||
    !Number.isFinite(time) ||
    time > now + MAX_CLOCK_SKEW_MS ||
    !(hasSize || (result === 'failed' && size == null))
  ) {
    return unknown();
  }
  return {
    result,
    finishedAt: new Date(time).toISOString(),
    sizeBytes: hasSize ? size : null,
  };
}

/** "unknown" when the path is unset or the file is missing or malformed. */
export async function readBackupStatus(
  path: string | undefined,
): Promise<BackupStatus> {
  if (!path) {
    return unknown();
  }
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size > MAX_FILE_BYTES) {
      return unknown();
    }
    return parseBackupStatus(await readFile(path, 'utf8'));
  } catch {
    return unknown();
  }
}
