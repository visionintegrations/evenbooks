import { normalizeSchedule, ScheduleInput } from './scheduleInput';

const policy = (domains: string[] = []) => ({
  orgEmails: new Set(['owner@books.test', 'staff@books.test']),
  allowedDomains: domains,
});
const defaults = { today: '2026-12-14', reportName: 'Monthly P&L' };
const base: ScheduleInput = {
  savedReportId: 3,
  repeat: 'monthly',
  dayOfMonth: 1,
  to: ['owner@books.test'],
};

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return { type: e.errorType, payload: e.payload };
  }
  return null;
};

describe('M7.4e schedule input', () => {
  it('fills defaults: start today, PDF on, subject = report name', () => {
    const n = normalizeSchedule(base, policy(), defaults);
    expect(n.recurrence.startDate).toBe('2026-12-14');
    expect(n.attachPdf).toBe(true);
    expect(n.subject).toBe('Monthly P&L');
    expect(n.to).toEqual(['owner@books.test']);
  });

  it('refuses an external address at save (empty allow-list) and names it', () => {
    const e = errorOf(() =>
      normalizeSchedule({ ...base, cc: ['cpa@firm.test'] }, policy(), defaults),
    );
    expect(e).toEqual({
      type: 'RECIPIENT_NOT_ALLOWED',
      payload: { recipients: ['cpa@firm.test'] },
    });
  });

  it('admits an allow-listed domain', () => {
    const n = normalizeSchedule(
      { ...base, cc: ['cpa@firm.test', 'owner@books.test'] },
      policy(['firm.test']),
      defaults,
    );
    expect(n.cc).toEqual(['cpa@firm.test']);
  });

  it('folds line breaks in the subject so no header can be injected', () => {
    const n = normalizeSchedule(
      { ...base, subject: 'Hi\r\nBcc: x@y.test' },
      policy(),
      defaults,
    );
    expect(n.subject).toBe('Hi Bcc: x@y.test');
  });

  it('refuses invalid addresses, empty To, too many, header injection, no format', () => {
    expect(
      errorOf(() =>
        normalizeSchedule({ ...base, to: ['x'] }, policy(), defaults),
      )?.type,
    ).toBe('RECIPIENT_INVALID');
    expect(
      errorOf(() => normalizeSchedule({ ...base, to: [] }, policy(), defaults))
        ?.type,
    ).toBe('RECIPIENTS_REQUIRED');
    const many = Array.from({ length: 26 }, () => 'owner@books.test');
    expect(
      errorOf(() =>
        normalizeSchedule({ ...base, to: many }, policy(), defaults),
      )?.type,
    ).toBe('RECIPIENTS_TOO_MANY');
    expect(
      errorOf(() =>
        normalizeSchedule(
          { ...base, subject: 'Hi\u0007there' },
          policy(),
          defaults,
        ),
      )?.type,
    ).toBe('SUBJECT_INVALID');
    expect(
      errorOf(() =>
        normalizeSchedule(
          { ...base, attachPdf: false, attachXlsx: false, bodyTable: false },
          policy(),
          defaults,
        ),
      )?.type,
    ).toBe('FORMAT_REQUIRED');
    expect(
      errorOf(() =>
        normalizeSchedule(
          { ...base, savedReportId: undefined },
          policy(),
          defaults,
        ),
      )?.type,
    ).toBe('SAVED_REPORT_REQUIRED');
  });
});
