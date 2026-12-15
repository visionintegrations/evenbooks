import { describe, expect, it } from 'vitest';
import type { Preferences } from '@/data/types';
import {
  accountNumbersLabel,
  accountNumbersPatch,
  addressPatch,
  categoriesSummary,
  changedPreferences,
  companyNameErrors,
  companyNamePatch,
  dateFormatLabel,
  formatCompanyAddress,
  invoiceNumberingErrors,
  invoiceNumberingForm,
  invoiceNumberingLabel,
  invoiceNumberingPatch,
  monthLabel,
  tabFrom,
  timezoneChoices,
} from './settings-model';

const PREFS: Preferences = {
  accountingBasis: 'accrual',
  invoiceAutoNumber: true,
  invoicePrefix: 'INV-',
  invoiceNextNumber: '00001',
  invoiceMessage: '',
  invoiceTermsAndConditions: '',
  expensePaymentAccountId: null,
  billPaymentAccountId: null,
  accountNumbersRequired: false,
  accountNumbersUnique: true,
};

const ADDRESS = {
  address1: '9 Elm',
  address2: '',
  city: 'Springfield',
  stateProvince: 'IL',
  postalCode: '62701',
  phone: '555',
};

describe('settings model', () => {
  it('picks the tab from ?tab= and falls back to Company', () => {
    expect(tabFrom('advanced')).toBe('advanced');
    expect(tabFrom('nope')).toBe('company');
    expect(tabFrom(undefined)).toBe('company');
  });

  it('formats months, date formats and addresses for read mode', () => {
    expect(monthLabel('april')).toBe('April');
    expect(dateFormatLabel('MM/DD/yyyy')).toBe('12/31/2026');
    expect(dateFormatLabel('custom')).toBe('custom');
    expect(formatCompanyAddress(ADDRESS)).toBe('9 Elm\nSpringfield, IL 62701');
    expect(
      formatCompanyAddress({ ...ADDRESS, address1: '', city: '', stateProvince: '', postalCode: '' }),
    ).toBe('');
  });

  it('keeps the current time zone in the choices', () => {
    expect(timezoneChoices('America/Chicago')[0]).toBe('America/New_York');
    expect(timezoneChoices('Africa/Nairobi')[0]).toBe('Africa/Nairobi');
  });

  it('company name: required, trimmed', () => {
    expect(companyNameErrors({ name: ' ', taxNumber: '' })).toEqual({ name: 'Enter your company name' });
    expect(companyNamePatch({ name: ' Acme Test ', taxNumber: ' 12-3 ' })).toEqual({
      name: 'Acme Test',
      taxNumber: '12-3',
    });
  });

  it('address patch sends the whole address with the changed part, trimmed', () => {
    expect(addressPatch(ADDRESS, { phone: ' 555-0100 ' })).toEqual({
      address: { ...ADDRESS, phone: '555-0100' },
    });
  });

  it('invoice numbering: custom numbers off auto-increment; next number must be digits', () => {
    expect(invoiceNumberingLabel(PREFS)).toBe('Off (next invoice no. INV-00001)');
    expect(invoiceNumberingLabel({ ...PREFS, invoiceAutoNumber: false })).toBe(
      'On (you enter each invoice number)',
    );
    const f = invoiceNumberingForm(PREFS);
    expect(f).toEqual({ custom: false, prefix: 'INV-', nextNumber: '00001' });
    expect(invoiceNumberingErrors({ ...f, nextNumber: 'A1' })).toHaveProperty('nextNumber');
    expect(invoiceNumberingErrors({ ...f, custom: true, nextNumber: 'A1' })).toEqual({});
    expect(invoiceNumberingPatch({ ...f, custom: true })).toEqual({ invoiceAutoNumber: false });
    expect(invoiceNumberingPatch({ custom: false, prefix: ' S- ', nextNumber: ' 10 ' })).toEqual({
      invoiceAutoNumber: true,
      invoicePrefix: 'S-',
      invoiceNextNumber: '10',
    });
  });

  it('only changed preferences are saved', () => {
    expect(
      changedPreferences(PREFS, {
        accountingBasis: 'accrual',
        invoiceMessage: 'Thanks',
        billPaymentAccountId: null,
      }),
    ).toEqual({ invoiceMessage: 'Thanks' });
  });

  it('summarises A2 categories', () => {
    expect(
      categoriesSummary({
        trackClasses: true,
        classPerTransaction: false,
        trackLocations: false,
        locationLabel: 'Store',
      }),
    ).toEqual({ classes: 'On (One to each row in transaction)', locations: 'Off' });
  });

  it('account numbers (G27): on requires a unique number on every account; off stops requiring one', () => {
    expect(accountNumbersPatch(true)).toEqual({ accountNumbersRequired: true, accountNumbersUnique: true });
    expect(accountNumbersPatch(false)).toEqual({ accountNumbersRequired: false });
    expect(changedPreferences(PREFS, accountNumbersPatch(true))).toEqual({ accountNumbersRequired: true });
    expect(accountNumbersLabel(PREFS)).toBe('Off');
    expect(accountNumbersLabel({ ...PREFS, accountNumbersRequired: true })).toBe('On');
  });
});
