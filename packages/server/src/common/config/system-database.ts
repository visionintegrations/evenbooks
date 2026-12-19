import { existsSync } from 'fs';
import { resolve } from 'path';
import { registerAs } from '@nestjs/config';

/**
 * Where the system database migrations or seeds live. An explicit env value
 * wins. Otherwise the working-directory default is used when it exists; in the
 * Docker image the working directory is the repo root, so the `src` folder
 * next to the compiled `dist` is tried too.
 */
export function resolveSystemDbDir(
  kind: 'migrations' | 'seeds',
  fromEnv: string | undefined,
  baseDir: string = __dirname,
  exists: (path: string) => boolean = existsSync,
): string {
  if (fromEnv) return fromEnv;
  const fallback = `./src/database/system/${kind}`;
  if (exists(fallback)) return fallback;
  const candidates = [
    resolve(baseDir, '../../database/system', kind),
    resolve(baseDir, '../../../src/database/system', kind),
  ];
  return candidates.find((c) => exists(c)) ?? fallback;
}

export default registerAs('systemDatabase', () => ({
  client: 'mysql',
  host: process.env.SYSTEM_DB_HOST || process.env.DB_HOST,
  port: process.env.SYSTEM_DB_PORT || process.env.DB_PORT || 3306,
  user: process.env.SYSTEM_DB_USER || process.env.DB_USER,
  password: process.env.SYSTEM_DB_PASSWORD || process.env.DB_PASSWORD,
  databaseName: process.env.SYSTEM_DB_NAME || process.env.DB_NAME,
  migrationDir: resolveSystemDbDir(
    'migrations',
    process.env.SYSTEM_DB_MIGRATION_DIR,
  ),
  seedsDir: resolveSystemDbDir('seeds', process.env.SYSTEM_DB_SEEDS_DIR),
}));
