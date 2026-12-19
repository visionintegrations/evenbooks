import { resolve } from 'path';
import { resolveSystemDbDir } from './system-database';

describe('resolveSystemDbDir', () => {
  const rel = 'database/system/migrations';
  const built = resolve('/app/packages/server/dist/common/config');
  const exists = (ok: string[]) => (p: string) => ok.includes(resolve(p));

  it('uses the environment value untouched when set', () => {
    expect(
      resolveSystemDbDir('migrations', '/custom/dir', built, () => false),
    ).toBe('/custom/dir');
  });

  it('keeps the working-directory default when it exists (CLI, dev)', () => {
    const cwdDir = resolve('./src', rel);
    expect(
      resolveSystemDbDir('migrations', undefined, built, exists([cwdDir])),
    ).toBe('./src/database/system/migrations');
  });

  it('finds the src folder next to dist when cwd is the image root', () => {
    const next = resolve('/app/packages/server/src', rel);
    expect(
      resolveSystemDbDir('migrations', undefined, built, exists([next])),
    ).toBe(next);
  });

  it('falls back to the default when nothing exists', () => {
    expect(resolveSystemDbDir('seeds', undefined, built, () => false)).toBe(
      './src/database/system/seeds',
    );
  });

  it('resolves seeds the same way', () => {
    const next = resolve('/app/packages/server/src', 'database/system/seeds');
    expect(resolveSystemDbDir('seeds', undefined, built, exists([next]))).toBe(
      next,
    );
  });
});
