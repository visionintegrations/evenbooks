import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultMoneyAccount, rememberAccount } from './default-account';

const options = [
  { id: 'cash', accountType: 'cash', balance: 500 },
  { id: 'seeded', accountType: 'bank', balance: 0 },
  { id: 'checking', accountType: 'bank', balance: -2500 },
  { id: 'savings', accountType: 'bank', balance: null },
];

describe('defaultMoneyAccount', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('takes a bank account with a balance over an untouched one listed first', () => {
    expect(defaultMoneyAccount(options, 'expense')).toBe('checking');
  });

  it('falls back to the first bank account, then the first choice, then nothing', () => {
    expect(defaultMoneyAccount([options[0]!, options[1]!, options[3]!], 'expense')).toBe('seeded');
    expect(defaultMoneyAccount([options[0]!], 'expense')).toBe('cash');
    expect(defaultMoneyAccount([], 'expense')).toBe('');
  });

  it('takes the account last used on that form, if it is still offered', () => {
    rememberAccount('expense', 'savings');
    expect(defaultMoneyAccount(options, 'expense')).toBe('savings');
    expect(defaultMoneyAccount(options, 'pay-bills')).toBe('checking');
    rememberAccount('expense', 'gone');
    expect(defaultMoneyAccount(options, 'expense')).toBe('checking');
  });

  it('lets the account named in Settings win', () => {
    rememberAccount('expense', 'savings');
    expect(defaultMoneyAccount(options, 'expense', 'cash')).toBe('cash');
  });

  it('works when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => rememberAccount('expense', 'savings')).not.toThrow();
    expect(defaultMoneyAccount(options, 'expense')).toBe('checking');
  });
});
