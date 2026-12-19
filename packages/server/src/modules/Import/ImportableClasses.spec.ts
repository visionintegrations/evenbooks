import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The registry finds an importable only through its @ImportableService
 * decorator, and Nest only builds it when a module provides it. A class missing
 * either makes the import of that resource fail at runtime, so this scans the
 * source for every class that extends `Importable`.
 */
const MODULES_DIR = join(__dirname, '..');

// Importables that are deliberately not registered, with the reason.
const NOT_REGISTERED: Record<string, string> = {
  // The tax rate model has no resource meta (fields, importable flag) yet.
  TaxRatesImportable: 'TaxRateModel has no resource meta',
};

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

const files = walk(MODULES_DIR);
const read = (file: string) => readFileSync(file, 'utf8');

const importables = files.flatMap((file) =>
  [...read(file).matchAll(/export class (\w+) extends Importable\b/g)].map(
    (match) => ({ name: match[1], file }),
  ),
);
const moduleSources = files
  .filter((file) => file.endsWith('.module.ts'))
  .map(read);

describe('importable classes', () => {
  it('finds the importables', () => {
    expect(importables.length).toBeGreaterThan(10);
  });

  it.each(importables.map((i) => [i.name, i.file]))(
    '%s is decorated and provided by a module',
    (name, file) => {
      if (NOT_REGISTERED[name]) return;
      const source = read(file);
      expect(source).toMatch(
        new RegExp(
          `@ImportableService\\(\\{[^}]*\\}\\)\\s*export class ${name}\\b`,
        ),
      );
      // Once for the import, at least once more in the providers.
      const provided = moduleSources.some(
        (src) => src.split(new RegExp(`\\b${name}\\b`)).length > 2,
      );
      expect({
        name,
        provided,
        file: relative(MODULES_DIR, file),
      }).toMatchObject({ provided: true });
    },
  );
});
