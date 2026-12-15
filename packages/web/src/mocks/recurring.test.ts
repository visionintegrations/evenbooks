import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecurringSource } from '@/data/types';
import { todayIso } from '@/lib/dates';
import { makeRecurringMock, resetRecurringMock } from './recurring';

const JOURNAL: RecurringSource = {
  txnType: 'journal_entry',
  input: {
    date: '2026-01-31',
    journalNo: '4',
    memo: 'Monthly accrual',
    locationId: null,
    lines: [
      { accountId: 'a1', debit: 30_000, credit: 0, description: '', contactId: null, classId: null },
      { accountId: 'a2', debit: 0, credit: 30_000, description: '', contactId: null, classId: null },
    ],
  },
};

const UNSCHEDULED = {
  name: 'Month-end accrual',
  scheduleType: 'unscheduled' as const,
  frequency: 'month' as const,
  repeatInterval: 1,
  startDate: '',
  endDate: null,
  maxOccurrences: null,
  daysInAdvance: 0,
  remindDaysBefore: 0,
};

describe('sample-data journal templates (G29)', () => {
  afterEach(() => resetRecurringMock());

  it('saves a journal template and Use creates a journal entry dated today with the same lines', async () => {
    const save = vi.fn(async () => ({ id: 'je77' }));
    const mock = makeRecurringMock(save);
    const { id } = await mock.createRecurring(JOURNAL, UNSCHEDULED);
    const t = (await mock.recurringTemplates()).find((x) => x.id === id)!;
    expect(t).toMatchObject({ txnType: 'journal_entry', txnTypeLabel: 'Journal Entry', amount: 30_000 });

    const result = await mock.useRecurring(id);
    expect(result).toEqual({ txnType: 'journal_entry', txnId: 'je77', date: todayIso() });
    const [sent] = save.mock.calls[0] as unknown as [RecurringSource];
    expect(sent.txnType).toBe('journal_entry');
    if (sent.txnType !== 'journal_entry') return;
    expect(sent.input.date).toBe(todayIso());
    expect(sent.input.lines).toEqual(JOURNAL.input.lines);
    // Each entry gets its own number.
    expect(sent.input.journalNo).not.toBe('');
    expect(sent.input.journalNo).not.toBe('4');
  });

  it('refuses an unbalanced journal template', async () => {
    const mock = makeRecurringMock(vi.fn());
    const unbalanced: RecurringSource = {
      txnType: 'journal_entry',
      input: {
        ...(JOURNAL.input as Extract<RecurringSource, { txnType: 'journal_entry' }>['input']),
        lines: [{ accountId: 'a1', debit: 100, credit: 0, description: '', contactId: null, classId: null }],
      },
    };
    await expect(mock.createRecurring(unbalanced, UNSCHEDULED)).rejects.toThrow(
      /Debits and credits must be equal/,
    );
  });
});
