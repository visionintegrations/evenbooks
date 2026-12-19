import { castCommaListEnvVarToArray } from './cast-comma-list-envvar-Array';

describe('castCommaListEnvVarToArray', () => {
  it.each([
    [undefined, []],
    ['', []],
    [',', []],
    [' , ,', []],
    ['a@example.test', ['a@example.test']],
    [' a.test ,, b.test, ', ['a.test', 'b.test']],
  ])('reads %j as %j', (value, expected) => {
    expect(castCommaListEnvVarToArray(value as string)).toEqual(expected);
  });
});
