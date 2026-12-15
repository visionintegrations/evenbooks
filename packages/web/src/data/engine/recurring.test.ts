import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { resetDimensions } from './dimensions';
import { engineSource } from './index';
import { scheduleBody } from './recurring';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

const RAW = {
  id: 7,
  name: 'Monthly rent',
  txn_type: 'bill',
  txn_type_label: 'Bill',
  schedule_type: 'scheduled',
  frequency: 'month',
  repeat_interval: 1,
  interval_label: 'Every month',
  start_date: '2026-12-01',
  end_date: null,
  max_occurrences: null,
  days_in_advance: 0,
  remind_days_before: 0,
  status: 'active',
  next_date: '2027-01-01',
  previous_date: '2026-12-01',
  contact_name: 'Harbor Lane Properties',
  amount: '1234.56',
  last_error: null,
  payload: { vendorId: 4, billDate: '2026-12-01' },
};

const SCHEDULE = {
  name: ' Monthly rent ',
  scheduleType: 'scheduled' as const,
  frequency: 'month' as const,
  repeatInterval: 1,
  startDate: '2026-12-01',
  endDate: null,
  maxOccurrences: 12,
  daysInAdvance: 3,
  remindDaysBefore: 5,
};

describe('recurring transactions on the engine', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetDimensions();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('lists templates: snake_case → domain, decimal amount → cents', async () => {
    stubEngine((req) => (pathOf(req) === 'GET /api/ob/recurring-transactions' ? { body: [RAW] } : undefined));
    const [t] = await engineSource.recurringTemplates();
    expect(t).toMatchObject({
      id: '7',
      txnType: 'bill',
      txnTypeLabel: 'Bill',
      intervalLabel: 'Every month',
      nextDate: '2027-01-01',
      previousDate: '2026-12-01',
      contactName: 'Harbor Lane Properties',
      amount: 123456,
      status: 'active',
    });
  });

  it('schedule body: only the fields of the chosen type', () => {
    expect(scheduleBody(SCHEDULE)).toEqual({
      name: 'Monthly rent',
      scheduleType: 'scheduled',
      frequency: 'month',
      repeatInterval: 1,
      startDate: '2026-12-01',
      maxOccurrences: 12,
      daysInAdvance: 3,
    });
    expect(scheduleBody({ ...SCHEDULE, scheduleType: 'reminder' })).toMatchObject({
      remindDaysBefore: 5,
    });
    expect(scheduleBody({ ...SCHEDULE, scheduleType: 'reminder' })).not.toHaveProperty('daysInAdvance');
    expect(scheduleBody({ ...SCHEDULE, scheduleType: 'unscheduled' })).toEqual({
      name: 'Monthly rent',
      scheduleType: 'unscheduled',
    });
  });

  it('make recurring from a bill posts the bill create body as the payload', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/dimensions/settings') return { status: 404, body: {} };
      if (p === 'POST /api/ob/recurring-transactions') return { status: 201, body: RAW };
      return undefined;
    });
    const r = await engineSource.createRecurring(
      {
        txnType: 'bill',
        input: {
          vendorId: '4',
          billDate: '2026-12-01',
          dueDate: '2026-12-31',
          billNo: 'R-1',
          memo: '',
          locationId: null,
          categoryLines: [{ accountId: '1020', description: 'Rent', amount: 123456, classId: null }],
          itemLines: [],
        },
      },
      SCHEDULE,
    );
    expect(r).toEqual({ id: '7' });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      name: 'Monthly rent',
      txnType: 'bill',
      scheduleType: 'scheduled',
      payload: {
        vendorId: 4,
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        entries: [{ index: 1, costAccountId: 1020, rate: 1234.56, quantity: 1, description: 'Rent' }],
      },
    });
  });

  it('make recurring from a journal entry (G29) posts the journal body without its number', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/dimensions/settings') return { status: 404, body: {} };
      if (p === 'POST /api/ob/recurring-transactions')
        return { status: 201, body: { ...RAW, txn_type: 'journal_entry', txn_type_label: 'Journal Entry' } };
      return undefined;
    });
    await engineSource.createRecurring(
      {
        txnType: 'journal_entry',
        input: {
          date: '2026-12-14',
          journalNo: '17',
          memo: ' Monthly accrual ',
          locationId: null,
          lines: [
            {
              accountId: '1020',
              debit: 25000,
              credit: 0,
              description: 'Accrue',
              contactId: null,
              classId: null,
            },
            { accountId: '1001', debit: 0, credit: 25000, description: '', contactId: '4', classId: null },
          ],
        },
      },
      { ...SCHEDULE, scheduleType: 'unscheduled' },
    );
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toEqual({
      name: 'Monthly rent',
      scheduleType: 'unscheduled',
      txnType: 'journal_entry',
      payload: {
        date: '2026-12-14',
        description: 'Monthly accrual',
        publish: true,
        entries: [
          { index: 1, accountId: 1020, debit: 250, note: 'Accrue' },
          { index: 2, accountId: 1001, credit: 250, contactId: 4 },
        ],
      },
    });
  });

  it('edit schedule sends the stored payload back unchanged', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/recurring-transactions/7') return { body: RAW };
      if (p === 'PUT /api/ob/recurring-transactions/7') return { body: RAW };
      return undefined;
    });
    await engineSource.updateRecurringSchedule('7', SCHEDULE);
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.body).toMatchObject({ txnType: 'bill', payload: RAW.payload, name: 'Monthly rent' });
  });

  it('pause, resume, delete, use and run hit their endpoints', async () => {
    const result = { txn_type: 'bill', txn_id: 55, occurrence_date: '2027-01-01' };
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p.startsWith('POST /api/ob/recurring-transactions/7/')) return { status: 201, body: result };
      if (p === 'DELETE /api/ob/recurring-transactions/7') return { body: { id: 7 } };
      return undefined;
    });
    await engineSource.setRecurringPaused('7', true);
    await engineSource.setRecurringPaused('7', false);
    expect(await engineSource.useRecurring('7')).toEqual({
      txnType: 'bill',
      txnId: '55',
      date: '2027-01-01',
    });
    await engineSource.runRecurring('7');
    await engineSource.deleteRecurring('7');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/recurring-transactions/7/pause',
      'POST /api/ob/recurring-transactions/7/resume',
      'POST /api/ob/recurring-transactions/7/use',
      'POST /api/ob/recurring-transactions/7/run',
      'DELETE /api/ob/recurring-transactions/7',
    ]);
  });

  it('surfaces engine service errors', async () => {
    stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/recurring-transactions/7/run'
        ? { status: 400, body: { errors: [{ type: 'RECURRING_TEMPLATE_PAUSED', code: 400 }] } }
        : undefined,
    );
    await expect(engineSource.runRecurring('7')).rejects.toThrow();
  });
});
