import { REPORT_TYPES, validateSavedReport } from './savedReports.utils';

describe('C3 saved report validation', () => {
  it('accepts a catalogue report type and trims the name', () => {
    const res = validateSavedReport({
      name: '  Monthly   P&L ',
      reportType: 'profit-and-loss-by-month',
      options: { period: 'this_year', basis: 'cash' },
    });
    expect(res).toEqual({
      value: {
        name: 'Monthly P&L',
        reportType: 'profit-and-loss-by-month',
        options: { period: 'this_year', basis: 'cash' },
      },
    });
  });

  it('rejects unknown report types, blank names and bad options', () => {
    expect(
      validateSavedReport({ name: 'x', reportType: 'sales-tax-liability' }),
    ).toEqual({
      error: 'REPORT_TYPE_UNKNOWN',
    });
    expect(validateSavedReport({ name: '   ', reportType: 'journal' })).toEqual(
      {
        error: 'SAVED_REPORT_NAME_REQUIRED',
      },
    );
    expect(
      validateSavedReport({ name: 'x'.repeat(101), reportType: 'journal' }),
    ).toEqual({
      error: 'SAVED_REPORT_NAME_REQUIRED',
    });
    expect(
      validateSavedReport({ name: 'x', reportType: 'journal', options: [1] }),
    ).toEqual({
      error: 'SAVED_REPORT_OPTIONS_INVALID',
    });
    expect(
      validateSavedReport({
        name: 'x',
        reportType: 'journal',
        options: { pad: 'y'.repeat(17000) },
      }),
    ).toEqual({ error: 'SAVED_REPORT_OPTIONS_INVALID' });
  });

  it('partial edits validate only the given fields', () => {
    expect(validateSavedReport({ name: 'Renamed' }, true)).toEqual({
      value: { name: 'Renamed' },
    });
  });

  it('keeps sales tax reports out (they belong to C2)', () => {
    expect(REPORT_TYPES.some((t) => t.includes('tax'))).toBe(false);
  });

  it('M7.4d: a custom report needs options.spec; group id and sharing pass through', () => {
    expect(
      validateSavedReport({ name: 'A', reportType: 'custom', options: {} }),
    ).toEqual({ error: 'SAVED_REPORT_OPTIONS_INVALID' });
    expect(
      validateSavedReport({
        name: 'A',
        reportType: 'custom',
        options: { spec: {} },
        groupId: 3,
        shared: false,
      }),
    ).toEqual({
      value: {
        name: 'A',
        reportType: 'custom',
        options: { spec: {} },
        groupId: 3,
        shared: false,
      },
    });
    expect(
      validateSavedReport({ name: 'A', reportType: 'journal', groupId: -1 }),
    ).toEqual({ error: 'REPORT_GROUP_NOT_FOUND' });
  });
});
