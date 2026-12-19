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
