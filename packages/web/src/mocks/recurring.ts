/**
 * MOCK DATA LAYER: recurring templates for demo sessions. Use / Run now create the transaction through the
 * sample source's own save calls, so the sample lists and balances move like the engine's do.
 */
import type { DataSource } from '@/data/source';
import type {
  RecurringResult,
  RecurringScheduleInput,
  RecurringSource,
  RecurringTemplate,
} from '@/data/types';
import { addDays, todayIso } from '@/lib/dates';
import { lineAmount } from '@/lib/money';
import { firstOccurrence, intervalLabel, nextOccurrence } from '@/features/recurring/recurring-schedule';
import { CUSTOMERS } from './fixtures/customers';
import { ACCOUNTS, VENDORS } from './fixtures/purchases';

type RecurringMock = Pick<
  DataSource,
  | 'recurringTemplates'
  | 'recurringReminders'
  | 'createRecurring'
  | 'updateRecurringSchedule'
  | 'setRecurringPaused'
  | 'deleteRecurring'
  | 'useRecurring'
  | 'runRecurring'
>;

interface MockTemplate extends RecurringTemplate {
  source: RecurringSource;
}

const LABELS = {
  invoice: 'Invoice',
  expense: 'Expense',
  bill: 'Bill',
  journal_entry: 'Journal Entry',
} as const;
const latency = <T>(v: T): Promise<T> =>
  new Promise((r) => setTimeout(() => r(structuredClone(v)), import.meta.env.MODE === 'test' ? 0 : 100));

function amountOf(s: RecurringSource): number {
  if (s.txnType === 'journal_entry') return s.input.lines.reduce((t, l) => t + Math.round(l.debit), 0);
  if (s.txnType === 'expense') return s.input.lines.reduce((t, l) => t + l.amount, 0);
  if (s.txnType === 'bill') {
    return (
      s.input.categoryLines.reduce((t, l) => t + l.amount, 0) +
      s.input.itemLines.reduce((t, l) => t + lineAmount(l.qty, Math.round(l.rate * 100)), 0)
    );
  }
  return s.input.lines.reduce((t, l) => t + lineAmount(l.qty, Math.round(l.rate * 100)), 0);
}

function contactOf(s: RecurringSource): string {
  if (s.txnType === 'invoice') return CUSTOMERS.find((c) => c.id === s.input.customerId)?.displayName ?? '';
  if (s.txnType === 'bill') return VENDORS.find((v) => v.id === s.input.vendorId)?.displayName ?? '';
  if (s.txnType === 'journal_entry') return '';
  return VENDORS.find((v) => v.id === s.input.payeeId)?.displayName ?? '';
}

function build(id: string, source: RecurringSource, s: RecurringScheduleInput): MockTemplate {
  const next = firstOccurrence(s, todayIso());
  return {
    ...s,
    id,
    source,
    txnType: source.txnType,
    txnTypeLabel: LABELS[source.txnType],
    status: s.scheduleType === 'unscheduled' || next ? 'active' : 'completed',
    intervalLabel: intervalLabel(s),
    previousDate: null,
    nextDate: next,
    contactName: contactOf(source),
    amount: amountOf(source),
    lastError: null,
  };
}

function seed(): MockTemplate[] {
  const today = todayIso();
  const monthly = (start: string): RecurringScheduleInput => ({
    name: '',
    scheduleType: 'scheduled',
    frequency: 'month',
    repeatInterval: 1,
    startDate: start,
    endDate: null,
    maxOccurrences: null,
    daysInAdvance: 0,
    remindDaysBefore: 0,
  });
  const rent = VENDORS[0]!;
  return [
    build(
      'rt1',
      {
        txnType: 'bill',
        input: {
          vendorId: rent.id,
          billDate: today,
          dueDate: addDays(today, 30),
          billNo: '',
          memo: 'Linen service',
          locationId: null,
          categoryLines: [
            {
              accountId: ACCOUNTS.find((a) => a.accountType === 'expense')?.id ?? '',
              description: 'Linen service',
              amount: 45_000,
              classId: null,
            },
          ],
          itemLines: [],
        },
      },
      { ...monthly(addDays(today, 5)), name: 'Monthly linen service' },
    ),
    build(
      'rt2',
      {
        txnType: 'expense',
        input: {
          payeeId: VENDORS[1]!.id,
          paymentAccountId: 'ba1',
          paymentDate: today,
          refNo: '',
          memo: 'Equipment check',
          locationId: null,
          lines: [
            {
              accountId: ACCOUNTS.find((a) => a.accountType === 'expense')?.id ?? '',
              description: '',
              amount: 12_500,
              classId: null,
            },
          ],
        },
      },
      { ...monthly(today), name: 'Electrical inspection', scheduleType: 'unscheduled' },
    ),
  ];
}

let templates: MockTemplate[] = seed();
let seq = 10;

const strip = ({ source: _s, ...t }: MockTemplate): RecurringTemplate => t;

const find = (id: string) => {
  const t = templates.find((x) => x.id === id);
  if (!t) throw new Error('The recurring template was not found.');
  return t;
};

/** Re-dates the stored transaction for one occurrence (due date keeps its offset). */
function dated(s: RecurringSource, date: string): RecurringSource {
  if (s.txnType === 'invoice') {
    const offset = Math.round((Date.parse(s.input.dueDate) - Date.parse(s.input.invoiceDate)) / 86_400_000);
    return {
      txnType: 'invoice',
      input: { ...s.input, invoiceNo: '', invoiceDate: date, dueDate: addDays(date, offset) },
    };
  }
  if (s.txnType === 'bill') {
    const offset = Math.round((Date.parse(s.input.dueDate) - Date.parse(s.input.billDate)) / 86_400_000);
    return {
      txnType: 'bill',
      input: {
        ...s.input,
        billNo: `RT-${date.replace(/-/g, '')}-${++seq}`,
        billDate: date,
        dueDate: addDays(date, offset),
      },
    };
  }
  if (s.txnType === 'journal_entry') {
    return {
      txnType: 'journal_entry',
      input: { ...s.input, journalNo: `RT-${date.replace(/-/g, '')}-${++seq}`, date },
    };
  }
  return { txnType: 'expense', input: { ...s.input, paymentDate: date } };
}

export function makeRecurringMock(save: (source: RecurringSource) => Promise<{ id: string }>): RecurringMock {
  const create = async (t: MockTemplate, date: string): Promise<RecurringResult> => {
    const { id } = await save(dated(t.source, date));
    return { txnType: t.txnType, txnId: id, date };
  };
  return {
    recurringTemplates: () => latency(templates.map(strip)),
    recurringReminders: () =>
      latency(
        templates
          .filter(
            (t) =>
              t.scheduleType === 'reminder' &&
              t.status === 'active' &&
              t.nextDate &&
              addDays(t.nextDate, -t.remindDaysBefore) <= todayIso(),
          )
          .map(strip),
      ),
    createRecurring: (source, schedule) => {
      if (source.txnType === 'journal_entry') {
        // Lines carry integer cents; round each one so the sums compare as whole cents, never as floats.
        const debit = source.input.lines.reduce((t, l) => t + Math.round(l.debit), 0);
        const credit = source.input.lines.reduce((t, l) => t + Math.round(l.credit), 0);
        if (debit !== credit || debit === 0) {
          return Promise.reject(
            new Error('Debits and credits must be equal before the template can be saved.'),
          );
        }
      }
      if (templates.some((t) => t.name.toLowerCase() === schedule.name.toLowerCase())) {
        return Promise.reject(new Error('A recurring template with this name exists.'));
      }
      const t = build(`rt${++seq}`, source, schedule);
      templates = [...templates, t];
      return latency({ id: t.id });
    },
    updateRecurringSchedule: (id, schedule) => {
      const old = find(id);
      const next = build(id, old.source, schedule);
      templates = templates.map((t) =>
        t.id === id
          ? {
              ...next,
              status: old.status === 'paused' ? 'paused' : next.status,
              previousDate: old.previousDate,
            }
          : t,
      );
      return latency(undefined);
    },
    setRecurringPaused: (id, paused) => {
      templates = templates.map((t) =>
        t.id === id
          ? paused
            ? { ...t, status: 'paused' }
            : { ...t, status: 'active', nextDate: firstOccurrence(t, todayIso()) }
          : t,
      );
      return latency(undefined);
    },
    deleteRecurring: (id) => {
      templates = templates.filter((t) => t.id !== id);
      return latency(undefined);
    },
    useRecurring: (id) => create(find(id), todayIso()),
    runRecurring: async (id) => {
      const t = find(id);
      if (t.scheduleType === 'unscheduled' || !t.nextDate || t.status !== 'active') {
        throw new Error('This template has no next occurrence to run.');
      }
      const result = await create(t, t.nextDate);
      const after = nextOccurrence(t.nextDate, t.startDate, t.frequency, t.repeatInterval);
      const done = (t.endDate && after > t.endDate) || false;
      templates = templates.map((x) =>
        x.id === id
          ? {
              ...x,
              previousDate: t.nextDate,
              nextDate: done ? null : after,
              status: done ? 'completed' : x.status,
            }
          : x,
      );
      return result;
    },
  };
}

/** Test helper. */
export function resetRecurringMock(): void {
  templates = seed();
  seq = 10;
}
