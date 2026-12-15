import { describe, expect, it } from 'vitest';
import type { Preferences } from '@/data/types';
import {
  multiCurrencyLabel,
  accountNumbersLabel,
  accountNumbersPatch,
  addressPatch,
  categoriesSummary,
  changedPreferences,
  companyNameErrors,
  companyNamePatch,
  dateFormatLabel,
  defaultDocMessage,
  formatCompanyAddress,
  invoiceNumberingErrors,
  invoiceNumberingForm,
  invoiceNumberingLabel,
  invoiceNumberingPatch,
  monthLabel,
  nextDocNumber,
  numberingForm,
  numberingLabel,
  numberingPatch,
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
  estimateAutoNumber: true,
  estimatePrefix: 'EST-',
  estimateNextNumber: '00004',
  estimateMessage: 'Good for 30 days.',
  estimateTermsAndConditions: '',
  receiptAutoNumber: false,
  receiptPrefix: 'REC-',
  receiptNextNumber: '00001',
  receiptMessage: 'Paid with thanks.',
  receiptTermsAndConditions: '',
  creditMemoAutoNumber: true,
  creditMemoPrefix: 'CN-',
  creditMemoNextNumber: '00012',
  creditMemoMessage: '',
  creditMemoTermsAndConditions: '',
  expensePaymentAccountId: null,
  billPaymentAccountId: null,
  accountNumbersRequired: false,
  accountNumbersUnique: true,
  itemIncomeAccountId: null,
  itemCostAccountId: null,
  itemInventoryAccountId: null,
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

  it('G39: estimates, sales receipts and credit memos number and word their own forms', () => {
    expect(numberingLabel(PREFS, 'estimate')).toBe('Off (next estimate no. EST-00004)');
    expect(numberingLabel(PREFS, 'receipt')).toBe('On (you enter each sales receipt number)');
    expect(numberingLabel(PREFS, 'creditMemo')).toBe('Off (next credit memo no. CN-00012)');
    expect(nextDocNumber(PREFS, 'estimate')).toBe('EST-00004');
    expect(nextDocNumber(PREFS, 'receipt')).toBe('');
    expect(nextDocNumber(PREFS, 'creditMemo')).toBe('CN-00012');
    expect(nextDocNumber(undefined, 'estimate')).toBe('');
    expect(defaultDocMessage(PREFS, 'estimate')).toBe('Good for 30 days.');
    expect(defaultDocMessage(PREFS, 'receipt')).toBe('Paid with thanks.');
    expect(defaultDocMessage(undefined, 'receipt')).toBe('');
    expect(numberingForm(PREFS, 'receipt')).toEqual({ custom: true, prefix: 'REC-', nextNumber: '00001' });
    expect(numberingPatch({ custom: false, prefix: ' Q- ', nextNumber: '7' }, 'estimate')).toEqual({
      estimateAutoNumber: true,
      estimatePrefix: 'Q-',
      estimateNextNumber: '7',
    });
    expect(numberingPatch({ custom: true, prefix: '', nextNumber: '' }, 'creditMemo')).toEqual({
      creditMemoAutoNumber: false,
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

describe('multi-currency row (M8-FX)', () => {
  it('reads On/Off, blank while loading and null without the engine module', () => {
    expect(multiCurrencyLabel({ enabled: true })).toBe('On');
    expect(multiCurrencyLabel({ enabled: false })).toBe('Off');
    expect(multiCurrencyLabel(undefined)).toBe('');
    expect(multiCurrencyLabel(null)).toBeNull();
  });
});
