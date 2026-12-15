/** Recurring transactions (B4) on the engine: `/api/ob/recurring-transactions`. */
import { toCents } from '@/lib/api/normalize';
import type {
  RecurringFrequency,
  RecurringResult,
  RecurringScheduleInput,
  RecurringScheduleType,
  RecurringSource,
  RecurringStatus,
  RecurringTemplate,
  RecurringTxnType,
} from '../types';
import { dimensions } from './dimensions';
import { request } from './http';
import { invoiceBody } from './invoices';
import { journalBody } from './journals';
import { billBody, expenseBody } from './purchases';

export interface RawRecurringTemplate {
  id: number;
  name: string;
  txnType: RecurringTxnType;
  txnTypeLabel: string;
  scheduleType: RecurringScheduleType;
  frequency: RecurringFrequency | null;
  repeatInterval: number | null;
  intervalLabel: string;
  startDate: string | null;
  endDate: string | null;
  maxOccurrences: number | null;
  daysInAdvance: number;
  remindDaysBefore: number;
  status: RecurringStatus;
  nextDate: string | null;
  previousDate: string | null;
  contactName: string | null;
  amount: string | number;
  lastError: string | null;
  payload?: Record<string, unknown>;
}

interface RawResult {
  txnType: RecurringTxnType;
  txnId: number;
  occurrenceDate: string;
}

export function mapRecurringTemplate(r: RawRecurringTemplate): RecurringTemplate {
  return {
    id: String(r.id),
    name: r.name,
    txnType: r.txnType,
    txnTypeLabel: r.txnTypeLabel,
    scheduleType: r.scheduleType,
    frequency: r.frequency ?? 'month',
    repeatInterval: r.repeatInterval ?? 1,
    intervalLabel: r.intervalLabel ?? '',
    startDate: r.startDate ?? '',
    endDate: r.endDate ?? null,
    maxOccurrences: r.maxOccurrences ?? null,
    daysInAdvance: r.daysInAdvance ?? 0,
    remindDaysBefore: r.remindDaysBefore ?? 0,
    status: r.status,
    nextDate: r.nextDate ?? null,
    previousDate: r.previousDate ?? null,
    contactName: r.contactName ?? '',
    amount: toCents(r.amount),
    lastError: r.lastError ?? null,
  };
}

/** The schedule part of a template body; unscheduled templates send no schedule. */
export function scheduleBody(s: RecurringScheduleInput): Record<string, unknown> {
  const body: Record<string, unknown> = { name: s.name.trim(), scheduleType: s.scheduleType };
  if (s.scheduleType === 'unscheduled') return body;
  Object.assign(body, {
    frequency: s.frequency,
    repeatInterval: s.repeatInterval,
    startDate: s.startDate,
    ...(s.endDate ? { endDate: s.endDate } : {}),
    ...(s.maxOccurrences ? { maxOccurrences: s.maxOccurrences } : {}),
  });
  if (s.scheduleType === 'scheduled') body.daysInAdvance = s.daysInAdvance;
  else body.remindDaysBefore = s.remindDaysBefore;
  return body;
}

/** The engine create DTO the form would POST, which the template stores as its payload. */
export async function sourcePayload(source: RecurringSource): Promise<Record<string, unknown>> {
  switch (source.txnType) {
    case 'invoice':
      return invoiceBody(source.input);
    case 'expense':
      return expenseBody(source.input, await dimensions());
    case 'bill':
      return billBody(source.input, await dimensions());
    case 'journal_entry': {
      // Each entry made from the template gets its own number from the engine.
      const { journalNumber: _number, ...body } = journalBody(source.input, await dimensions());
      return body;
    }
  }
}

const mapResult = (r: RawResult): RecurringResult => ({
  txnType: r.txnType,
  txnId: String(r.txnId),
  date: r.occurrenceDate,
});

export async function listRecurring(): Promise<RecurringTemplate[]> {
  const rows = await request<RawRecurringTemplate[]>('GET', '/api/ob/recurring-transactions');
  return rows.map(mapRecurringTemplate);
}

export async function listRecurringReminders(): Promise<RecurringTemplate[]> {
  const rows = await request<RawRecurringTemplate[]>('GET', '/api/ob/recurring-transactions/reminders');
  return rows.map(mapRecurringTemplate);
}

export async function createRecurring(
  source: RecurringSource,
  schedule: RecurringScheduleInput,
): Promise<{ id: string }> {
  const body = { ...scheduleBody(schedule), txnType: source.txnType, payload: await sourcePayload(source) };
  const saved = await request<RawRecurringTemplate>('POST', '/api/ob/recurring-transactions', { body });
  return { id: String(saved.id) };
}

/** Edits the name and schedule; the stored transaction (payload) is sent back unchanged. */
export async function updateRecurringSchedule(id: string, schedule: RecurringScheduleInput): Promise<void> {
  const current = await request<RawRecurringTemplate>('GET', '/api/ob/recurring-transactions/{id}', {
    path: { id },
  });
  await request('PUT', '/api/ob/recurring-transactions/{id}', {
    path: { id },
    body: { ...scheduleBody(schedule), txnType: current.txnType, payload: current.payload ?? {} },
  });
}

export async function setRecurringPaused(id: string, paused: boolean): Promise<void> {
  await request(
    'POST',
    paused ? '/api/ob/recurring-transactions/{id}/pause' : '/api/ob/recurring-transactions/{id}/resume',
    { path: { id }, body: {} },
  );
}

export async function deleteRecurring(id: string): Promise<void> {
  await request('DELETE', '/api/ob/recurring-transactions/{id}', { path: { id } });
}

export async function useRecurring(id: string): Promise<RecurringResult> {
  return mapResult(
    await request<RawResult>('POST', '/api/ob/recurring-transactions/{id}/use', { path: { id }, body: {} }),
  );
}

export async function runRecurring(id: string): Promise<RecurringResult> {
  return mapResult(
    await request<RawResult>('POST', '/api/ob/recurring-transactions/{id}/run', { path: { id }, body: {} }),
  );
}
