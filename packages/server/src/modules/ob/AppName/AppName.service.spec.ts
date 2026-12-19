import {
  AppNameService,
  DEFAULT_APP_NAME,
  MAX_APP_NAME_LENGTH,
  normalizeAppName,
} from './AppName.service';

const modelReturning = (row: unknown) =>
  ({
    query: () => ({
      findOne: async () => {
        if (row instanceof Error) throw row;
        return row;
      },
    }),
  }) as any;

describe('normalizeAppName', () => {
  it('trims and accepts ordinary names', () => {
    expect(normalizeAppName('  Acme Books  ')).toBe('Acme Books');
    expect(normalizeAppName('Büchér & Co.')).toBe('Büchér & Co.');
    expect(normalizeAppName('a'.repeat(MAX_APP_NAME_LENGTH))).toHaveLength(
      MAX_APP_NAME_LENGTH,
    );
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['too long', 'a'.repeat(MAX_APP_NAME_LENGTH + 1)],
    ['a line break', 'Acme\nBcc: x@example.test'],
    ['a carriage return', 'Acme\rBooks'],
    ['a tab', 'Acme\tBooks'],
    ['a null character', 'Acme\u0000'],
    ['a line separator', 'Acme\u2028Books'],
    ['an angle bracket', '<b>Acme</b>'],
    ['a closing bracket', 'Acme>'],
    ['a number', 42],
    ['nothing', undefined],
    ['null', null],
  ])('refuses %s', (_label, value) => {
    expect(normalizeAppName(value)).toBeNull();
  });
});

describe('normalizeAppName: characters', () => {
  it('refuses emoji and other characters outside the basic plane', () => {
    expect(normalizeAppName('Books \u{1F4D8}')).toBeNull();
    expect(normalizeAppName('\u{20BB7} Books')).toBeNull();
  });

  it('refuses zero-width and direction-changing characters', () => {
    for (const c of [
      '\u200b',
      '\u200d',
      '\u200e',
      '\u202e',
      '\u2066',
      '\ufeff',
    ]) {
      expect(normalizeAppName(`Bo${c}oks`)).toBeNull();
    }
  });

  it('still accepts accents and other scripts', () => {
    expect(normalizeAppName('Caf\u00e9 \u8cb8\u65b9')).toBe(
      'Caf\u00e9 \u8cb8\u65b9',
    );
  });
});

describe('AppNameService', () => {
  it('is the default when nothing was set', async () => {
    const service = new AppNameService(modelReturning(undefined));
    expect(await service.get()).toBe(DEFAULT_APP_NAME);
    expect(await service.getState()).toEqual({
      name: 'Evenbooks',
      isDefault: true,
      defaultName: 'Evenbooks',
    });
  });

  it('returns the stored name', async () => {
    const service = new AppNameService(modelReturning({ value: 'Acme Books' }));
    expect(await service.get()).toBe('Acme Books');
    expect((await service.getState()).isDefault).toBe(false);
  });

  it('falls back to the default, without throwing, when it cannot be read', async () => {
    const service = new AppNameService(modelReturning(new Error('db gone')));
    expect(await service.get()).toBe(DEFAULT_APP_NAME);
    expect(await service.getCustom()).toBeNull();
  });

  it('falls back to the default when the stored value is not valid', async () => {
    const service = new AppNameService(modelReturning({ value: 'a<b' }));
    expect(await service.get()).toBe(DEFAULT_APP_NAME);
  });
});
