import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseBackupStatus, readBackupStatus } from './backupStatus';

const UNKNOWN = { result: 'unknown', finishedAt: null, sizeBytes: null };
const file = (change: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: 'evenbooks-backup-status',
    format_version: 1,
    result: 'success',
    finished_at: '2026-12-18T02:00:00Z',
    size_bytes: 1048576,
    ...change,
  });
const NOW = Date.parse('2026-12-18T12:00:00Z');

describe('backup status file', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eb-status-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const read = async (text: string) => {
    const path = join(dir, 'status.json');
    await writeFile(path, text);
    return readBackupStatus(path);
  };
  // Not in the future on any clock this runs on.
  const past = { finished_at: '2024-01-02T03:04:05Z' };

  it('reads a successful run and returns only the listed fields', async () => {
    expect(
      await read(file({ ...past, path: '/backups/x', error: 'e' })),
    ).toEqual({
      result: 'success',
      finishedAt: '2024-01-02T03:04:05.000Z',
      sizeBytes: 1048576,
    });
  });

  it('reads a failed run, with or without a size', async () => {
    const failed = {
      result: 'failed',
      finishedAt: '2024-01-02T03:04:05.000Z',
    };
    expect(
      await read(file({ ...past, result: 'failed', size_bytes: null })),
    ).toEqual({ ...failed, sizeBytes: null });
    expect(
      await read(file({ ...past, result: 'failed', size_bytes: 5 })),
    ).toEqual({ ...failed, sizeBytes: 5 });
  });

  it('is unknown without a path, a file, or for a directory', async () => {
    expect(await readBackupStatus(undefined)).toEqual(UNKNOWN);
    expect(await readBackupStatus('')).toEqual(UNKNOWN);
    expect(await readBackupStatus(join(dir, 'missing.json'))).toEqual(UNKNOWN);
    expect(await readBackupStatus(dir)).toEqual(UNKNOWN);
  });

  it('is unknown for a file that is too large', async () => {
    expect(await read(file(past) + ' '.repeat(64 * 1024))).toEqual(UNKNOWN);
  });

  it.each([
    ['empty', ''],
    ['not JSON', 'success'],
    ['cut off', file().slice(0, -5)],
    ['null', 'null'],
    ['a list', '[]'],
    ['another format', file({ format: 'other' })],
    ['another version', file({ format_version: 2 })],
    ['another result', file({ result: 'ok' })],
    ['no time', file({ finished_at: undefined })],
    ['a time without Z', file({ finished_at: '2026-12-18T02:00:00' })],
    ['an impossible time', file({ finished_at: '2026-13-45T02:00:00Z' })],
    ['a time far in the future', file({ finished_at: '2027-12-18T02:00:00Z' })],
    ['success without a size', file({ size_bytes: null })],
    ['a negative size', file({ size_bytes: -1 })],
    ['a size in text', file({ size_bytes: '10' })],
  ])('is unknown when the content is %s', (_name, text) => {
    expect(parseBackupStatus(text, NOW)).toEqual(UNKNOWN);
  });
});
