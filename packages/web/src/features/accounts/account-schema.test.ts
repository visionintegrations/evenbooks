import { describe, expect, it } from 'vitest';
import type { DetailType } from '@/data/types';
import {
  changeAccountType,
  defaultDetailType,
  detailTypesFor,
  emptyAccount,
  toAccountInput,
  validateAccount,
} from './account-schema';

const dt = (key: string, accountTypes: string[], isDefaultFor: string[] = []): DetailType => ({
  key,
  label: key,
  description: '',
  accountTypes,
  isDefaultFor,
});

describe('account form', () => {
  it('validates name, number and parent like the engine DTO', () => {
    expect(validateAccount({ ...emptyAccount(), name: '' }).name).toBe('Enter an account name');
    expect(validateAccount({ ...emptyAccount(), name: 'Ab' }).name).toMatch(/at least 3/);
    expect(validateAccount({ ...emptyAccount(), name: 'Car:Fuel' }).name).toMatch(/colon/);
    expect(validateAccount({ ...emptyAccount(), name: 'Fuel', code: '12' }).code).toMatch(/3 to 6/);
    expect(validateAccount({ ...emptyAccount(), name: 'Fuel', code: '1234567' }).code).toMatch(/3 to 6/);
    expect(validateAccount({ ...emptyAccount(), name: 'Fuel', isSub: true }).parentId).toMatch(/parent/);
    expect(validateAccount({ ...emptyAccount(), name: 'Fuel', code: '6110' })).toEqual({});
  });

  it('asks for a number when the company requires account numbers (G27)', () => {
    const v = { ...emptyAccount(), name: 'Fuel' };
    expect(validateAccount(v)).toEqual({});
    expect(validateAccount(v, { numbersRequired: true }).code).toBe('Enter an account number');
    expect(validateAccount({ ...v, code: '  ' }, { numbersRequired: true }).code).toBe(
      'Enter an account number',
    );
    expect(validateAccount({ ...v, code: '6110' }, { numbersRequired: true })).toEqual({});
  });

  it('maps to the data-source input; the parent only when it is a sub-account', () => {
    expect(
      toAccountInput({
        name: ' Fuel ',
        code: ' 6110 ',
        accountType: 'expense',
        detailType: '',
        isSub: false,
        parentId: '7',
        description: ' gas ',
      }),
    ).toEqual({
      name: 'Fuel',
      code: '6110',
      accountType: 'expense',
      detailType: null,
      parentId: null,
      description: 'gas',
    });
    expect(toAccountInput({ ...emptyAccount(), name: 'Fuel', isSub: true, parentId: '7' }).parentId).toBe(
      '7',
    );
  });

  it('picks the engine default detail type for a type, else the first allowed', () => {
    const all = [
      dt('cash_on_hand', ['cash', 'bank'], ['cash']),
      dt('checking', ['cash', 'bank'], ['bank']),
      dt('savings', ['bank']),
    ];
    expect(defaultDetailType(all, 'bank')).toBe('checking');
    expect(defaultDetailType(all, 'cash')).toBe('cash_on_hand');
    expect(defaultDetailType([dt('savings', ['bank'])], 'bank')).toBe('savings');
    expect(defaultDetailType(all, 'equity')).toBe('');
    expect(detailTypesFor(all, 'bank').map((d) => d.key)).toEqual(['cash_on_hand', 'checking', 'savings']);
  });
});

describe('changeAccountType', () => {
  const sub = { ...emptyAccount('expense'), isSub: true, parentId: 'utilities' };

  it('clears a parent that is not a valid choice for the new type', () => {
    const next = changeAccountType(sub, 'other-expense', ['travel'], 'x');
    expect(next).toMatchObject({ accountType: 'other-expense', detailType: 'x', parentId: '' });
    expect(toAccountInput({ ...next, name: 'Phone' }).parentId).toBeNull();
  });

  it('keeps a parent that still matches', () => {
    expect(changeAccountType(sub, 'expense', ['utilities'], '').parentId).toBe('utilities');
  });
});
