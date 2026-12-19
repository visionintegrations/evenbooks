import { RecurringGenerator, TxnCreator } from './RecurringGenerator.service';
import { RecurringStore } from './RecurringStore.service';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { CreatorGate, creatorDenied } from './RecurringCreatorGate.service';
import { initialState, Schedule } from './schedule';

/** An in-memory RecurringStore with the same compare-and-set and unique-key semantics. */
class FakeStore {
  templates = new Map<number, any>();
  runs: { templateId: number; key: string; kind: string; txnId: number }[] = [];

  async findTemplate(id: number) {
    const t = this.templates.get(id);
    return t ? { ...t } : undefined;
  }
  async dueTemplateIds(today: string) {
    return [...this.templates.values()]
      .filter(
        (t) =>
          t.status === 'active' &&
          t.scheduleType === 'scheduled' &&
          t.triggerDate &&
          t.triggerDate <= today,
      )
      .map((t) => t.id);
  }
  async runExists(templateId: number, key: string) {
    return this.runs.some((r) => r.templateId === templateId && r.key === key);
  }
  async scheduledRunCount(templateId: number) {
    return this.runs.filter(
      (r) => r.templateId === templateId && r.kind === 'scheduled',
    ).length;
  }
  async advance(id: number, occ: string, next: any, count: number) {
    const t = this.templates.get(id);
    if (!t || t.nextDate !== occ || t.status !== 'active') return false;
    Object.assign(t, {
      nextDate: next.nextDate,
      triggerDate: next.triggerDate,
      status: next.status,
      previousDate: occ,
      occurrencesCount: count,
      failureCount: 0,
      lastError: null,
    });
    return true;
  }
  async recordFailure(id: number, message: string) {
    const t = this.templates.get(id);
    t.failureCount += 1;
    t.lastError = message;
    if (t.failureCount >= 5) t.status = 'paused';
  }
  async pauseWithError(id: number, message: string) {
    const t = this.templates.get(id);
    t.failureCount += 1;
    t.lastError = message;
    if (t.status === 'active') t.status = 'paused';
  }
}

const template = (over: Partial<ObRecurringTemplate> = {}) =>
  ({
    id: 1,
    name: 'Rent',
    txnType: 'bill',
    scheduleType: 'scheduled',
    frequency: 'month',
    repeatInterval: 1,
    startDate: '2026-12-01',
    endDate: null,
    maxOccurrences: null,
    daysInAdvance: 0,
    remindDaysBefore: 0,
    status: 'active',
    nextDate: '2026-12-01',
    triggerDate: '2026-12-01',
    previousDate: null,
    occurrencesCount: 0,
    failureCount: 0,
    lastError: null,
    createdBy: 7,
    payload: JSON.stringify({
      vendorId: 3,
      billDate: '2026-12-01',
      dueDate: '2026-12-31',
      entries: [{ index: 1, itemId: 1, quantity: 1, rate: 1500 }],
    }),
    ...over,
  }) as any;

function setup(
  over: Partial<ObRecurringTemplate> = {},
  gate: CreatorGate = { denyReason: jest.fn(async () => null) },
) {
  const ctx = new Map<string, unknown>([['userId', 5]]);
  const cls = {
    get: (k: string) => ctx.get(k),
    set: (k: string, v: unknown) => ctx.set(k, v),
  };
  const store = new FakeStore();
  store.templates.set(1, template(over));
  let nextTxnId = 100;
  const actingUsers: unknown[] = [];
  const created: { date: string; key: string; payload: any }[] = [];
  // The fake engine: inserting the run row fails on a duplicate key, like the subscriber inside the trx.
  const creator: TxnCreator = {
    create: jest.fn(async (t, payload, run) => {
      if (
        store.runs.some(
          (r) => r.templateId === t.id && r.key === run.occurrenceKey,
        )
      ) {
        const err: any = new Error('dup');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      actingUsers.push(ctx.get('userId'));
      const txnId = nextTxnId++;
      store.runs.push({
        templateId: t.id,
        key: run.occurrenceKey,
        kind: run.kind,
        txnId,
      });
      created.push({
        date: run.occurrenceDate,
        key: run.occurrenceKey,
        payload,
      });
      return txnId;
    }),
  };
  const generator = new RecurringGenerator(
    store as unknown as RecurringStore,
    creator,
    { today: async () => '2026-12-13' } as any,
    gate,
    cls as any,
  );
  return { store, creator, generator, created, gate, actingUsers, ctx };
}

describe('B4 RecurringGenerator', () => {
  it('generates every due occurrence up to today and advances the schedule', async () => {
    const { generator, created, store } = setup({
      frequency: 'week',
      startDate: '2026-12-01',
    });
    await generator.generateDue();
    expect(created.map((c) => c.date)).toEqual(['2026-12-01', '2026-12-08']);
    const t = store.templates.get(1);
    expect(t).toMatchObject({
      nextDate: '2026-12-15',
      previousDate: '2026-12-08',
      occurrencesCount: 2,
    });
    // Dated on the occurrence, due-date offset kept, generated bill number.
    expect(created[1].payload).toMatchObject({
      billDate: '2026-12-08',
      dueDate: '2027-01-07',
      billNumber: 'RT1-20261208',
      open: true,
    });
  });

  it('creates N days in advance but dates the transaction on the occurrence', async () => {
    const { generator, created } = setup({
      startDate: '2026-12-15',
      nextDate: '2026-12-15',
      triggerDate: '2026-12-12',
      daysInAdvance: 3,
    });
    await generator.generateDue();
    expect(created.map((c) => c.date)).toEqual(['2026-12-15']);
  });

  it('never auto-generates reminder or paused templates', async () => {
    for (const over of [
      { scheduleType: 'reminder' },
      { status: 'paused' },
    ] as any[]) {
      const { generator, created } = setup(over);
      await generator.generateDue();
      expect(created).toHaveLength(0);
    }
  });

  it('does not duplicate an occurrence whose run already exists (crash after commit)', async () => {
    const { generator, created, store } = setup();
    store.runs.push({
      templateId: 1,
      key: '2026-12-01',
      kind: 'scheduled',
      txnId: 99,
    });
    await generator.generateDue();
    // Only advances past Dec 1; next is Jan 1, not due.
    expect(created).toHaveLength(0);
    expect(store.templates.get(1)).toMatchObject({
      nextDate: '2027-01-01',
      occurrencesCount: 1,
    });
  });

  it('treats a lost race (duplicate key) as already generated and advances once', async () => {
    const { generator, store, creator } = setup();
    (creator.create as jest.Mock).mockImplementationOnce(async () => {
      // Another worker committed the same occurrence first.
      store.runs.push({
        templateId: 1,
        key: '2026-12-01',
        kind: 'scheduled',
        txnId: 7,
      });
      const err: any = new Error('dup');
      err.nativeError = { code: 'ER_DUP_ENTRY' };
      throw err;
    });
    await generator.generateDue();
    expect(store.runs.filter((r) => r.key === '2026-12-01')).toHaveLength(1);
    expect(store.templates.get(1).nextDate).toBe('2027-01-01');
  });

  it('two concurrent run-now calls produce two different occurrences, never the same one twice', async () => {
    const { generator, created } = setup({
      nextDate: '2027-01-01',
      triggerDate: '2027-01-01',
    });
    const results = await Promise.all([
      generator.runNext(1),
      generator.runNext(1),
    ]);
    const dates = created.map((c) => c.date).sort();
    expect(new Set(dates).size).toBe(dates.length);
    expect(results.map((r) => r.occurrenceDate).sort()).toEqual(dates);
  });

  it('a deadlock on the run key is retried, never surfaced as a failure', async () => {
    const { generator, creator, created } = setup();
    const real = (creator.create as jest.Mock).getMockImplementation()!;
    (creator.create as jest.Mock).mockImplementationOnce(async () => {
      const err: any = new Error('Deadlock found');
      err.nativeError = { code: 'ER_LOCK_DEADLOCK' };
      throw err;
    });
    (creator.create as jest.Mock).mockImplementation(real);
    const r = await generator.runNext(1);
    expect(r.occurrenceDate).toBe('2026-12-01');
    expect(created.map((c) => c.date)).toEqual(['2026-12-01']);
  });

  it('six concurrent run-now calls give six consecutive occurrences', async () => {
    const { generator, created } = setup();
    const out = await Promise.all(
      Array.from({ length: 6 }, () => generator.runNext(1)),
    );
    const dates = out.map((o) => o.occurrenceDate).sort();
    expect(new Set(dates).size).toBe(6);
    expect(created).toHaveLength(6);
    expect(dates[0]).toBe('2026-12-01');
    expect(dates[5]).toBe('2027-05-01');
  });

  it('run-now backs off and retries when another caller already generated the occurrence', async () => {
    const { generator, created } = setup();
    const real = (generator as any).generateOccurrence.bind(generator);
    const spy = jest
      .spyOn(generator as any, 'generateOccurrence')
      .mockImplementationOnce(async () => ({
        status: 'already',
        occurrenceDate: '2026-12-01',
      }))
      .mockImplementation(real);
    const timer = jest.spyOn(global, 'setTimeout');
    const r = await generator.runNext(1);
    expect(spy).toHaveBeenCalledTimes(2);
    // A back-off pause of 25-100 ms ran between the two attempts.
    const delays = timer.mock.calls.map((c) => Number(c[1]));
    expect(delays.some((ms) => ms >= 25 && ms <= 100)).toBe(true);
    expect(r.occurrenceDate).toBe('2026-12-01');
    expect(created).toHaveLength(1);
    timer.mockRestore();
  });

  it('run-now that only ever finds the occurrence already generated ends in a 409', async () => {
    const { generator, created } = setup();
    jest
      .spyOn(generator as any, 'generateOccurrence')
      .mockResolvedValue({ status: 'already', occurrenceDate: '2026-12-01' });
    await expect(generator.runNext(1)).rejects.toMatchObject({
      errorType: 'RECURRING_OCCURRENCE_ALREADY_GENERATED',
    });
    expect(created).toHaveLength(0);
  });

  it('a lost race that keeps losing ends in a 409, not a 500', async () => {
    const { generator, creator } = setup();
    (creator.create as jest.Mock).mockImplementation(async () => {
      const err: any = new Error('Deadlock found');
      err.code = 'ER_LOCK_DEADLOCK';
      throw err;
    });
    await expect(generator.runNext(1)).rejects.toMatchObject({
      errorType: 'RECURRING_OCCURRENCE_ALREADY_GENERATED',
    });
  });

  it('completes after max occurrences', async () => {
    const { generator, store, created } = setup({
      frequency: 'week',
      maxOccurrences: 1,
    });
    await generator.generateDue();
    expect(created).toHaveLength(1);
    expect(store.templates.get(1)).toMatchObject({
      status: 'completed',
      nextDate: null,
    });
  });

  it('records a transient failure without advancing, and pauses after 5', async () => {
    const { generator, store, creator } = setup();
    (creator.create as jest.Mock).mockRejectedValue(
      Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    );
    for (let i = 0; i < 4; i++) await generator.generateDue();
    expect(store.templates.get(1)).toMatchObject({
      failureCount: 4,
      status: 'active',
    });
    await generator.generateDue();
    expect(store.templates.get(1)).toMatchObject({
      nextDate: '2026-12-01',
      failureCount: 5,
      status: 'paused',
    });
  });

  it.each([
    ['a closed period', 'TRANSACTIONS_DATE_LOCKED', undefined],
    // A1 closing date: the override hook's rejections are terminal too.
    ['a closing date override denial', 'CLOSING_DATE_OVERRIDE_FORBIDDEN', 403],
    ['a closing date password demand', 'CLOSING_DATE_PASSWORD_REQUIRED', 400],
    ['a wrong closing date password', 'CLOSING_DATE_PASSWORD_INVALID', 403],
    ['a deleted contact', 'CONTACT_NOT_FOUND', undefined],
    ['an invalid payload', 'RECURRING_PAYLOAD_INVALID', undefined],
  ])(
    'pauses at once with lastError on %s instead of retrying every scan',
    async (_label, errorType, httpStatus) => {
      const { generator, store, creator } = setup();
      (creator.create as jest.Mock).mockRejectedValue(
        Object.assign(new Error('rejected'), { errorType, httpStatus }),
      );
      await generator.generateDue();
      expect(store.templates.get(1)).toMatchObject({
        nextDate: '2026-12-01',
        status: 'paused',
      });
      expect(store.templates.get(1).lastError).toContain(errorType);
      await generator.generateDue();
      expect(creator.create).toHaveBeenCalledTimes(1);
    },
  );

  it('posts scheduled occurrences as the template creator, then restores the context user', async () => {
    const { generator, actingUsers, ctx } = setup({ createdBy: 7 } as any);
    await generator.generateDue();
    expect(actingUsers.length).toBeGreaterThan(0);
    expect(new Set(actingUsers)).toEqual(new Set([7]));
    expect(ctx.get('userId')).toBe(5);
  });

  it('use and run-now post as the calling user', async () => {
    const { generator, actingUsers } = setup({
      createdBy: 7,
      nextDate: '2027-01-01',
      triggerDate: '2027-01-01',
    } as any);
    await generator.use(1, '2026-12-20');
    await generator.runNext(1);
    expect(actingUsers).toEqual([5, 5]);
  });

  it('pauses with lastError and posts nothing when the creator lost permission', async () => {
    const reason = creatorDenied('The creator no longer has permission.');
    const { generator, store, creator, gate } = setup({ createdBy: 7 } as any, {
      denyReason: jest.fn(async () => reason),
    });
    await expect(generator.generateDue()).resolves.toBe(0);
    expect(creator.create).not.toHaveBeenCalled();
    expect(gate.denyReason).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, createdBy: 7 }),
    );
    expect(store.templates.get(1)).toMatchObject({
      nextDate: '2026-12-01',
      status: 'paused',
      lastError: reason,
    });
  });

  it('treats a failing creator check as transient and posts nothing', async () => {
    const { generator, store, creator } = setup(
      {},
      {
        denyReason: jest.fn(async () => {
          throw new Error('connection lost');
        }),
      },
    );
    await generator.generateDue();
    expect(creator.create).not.toHaveBeenCalled();
    expect(store.templates.get(1)).toMatchObject({
      status: 'active',
      failureCount: 1,
    });
    expect(store.templates.get(1).lastError).toContain('connection lost');
  });

  it('pauses at once when a referenced record no longer exists (Objection NotFoundError)', async () => {
    const { generator, store, creator } = setup();
    (creator.create as jest.Mock).mockRejectedValue(
      Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' }),
    );
    await generator.generateDue();
    expect(store.templates.get(1).status).toBe('paused');
    expect(store.templates.get(1).lastError).toMatch(/^RECORD_NOT_FOUND: /);
  });

  it('use creates a transaction dated as asked and leaves the schedule alone', async () => {
    const { generator, store, created } = setup({
      nextDate: '2027-01-01',
      triggerDate: '2027-01-01',
    });
    const r1 = await generator.use(1, '2026-12-20');
    const r2 = await generator.use(1);
    expect(created.map((c) => c.date)).toEqual(['2026-12-20', '2026-12-13']);
    expect(r1.txnId).not.toBe(r2.txnId);
    expect(created[0].key).toMatch(/^use:/);
    expect(created[0].payload.billNumber).toMatch(/^RT1-20261220-[a-z0-9]{4}$/);
    expect(store.templates.get(1)).toMatchObject({
      nextDate: '2027-01-01',
      occurrencesCount: 0,
    });
  });

  it('refuses run-now on unscheduled, paused and completed templates', async () => {
    for (const [over, code] of [
      [
        { scheduleType: 'unscheduled', nextDate: null },
        'RECURRING_TEMPLATE_UNSCHEDULED',
      ],
      [{ status: 'paused' }, 'RECURRING_TEMPLATE_PAUSED'],
      [{ status: 'completed', nextDate: null }, 'RECURRING_TEMPLATE_COMPLETED'],
    ] as any[]) {
      const { generator } = setup(over);
      await expect(generator.runNext(1)).rejects.toMatchObject({
        errorType: code,
      });
    }
  });

  describe('a start date already in the past in company time (today is 2026-12-13)', () => {
    // The template as the create endpoint stores it: initialState(schedule, today).
    const created = (schedule: Partial<Schedule>, today = '2026-12-13') => {
      const s = {
        scheduleType: 'scheduled',
        repeatInterval: 1,
        daysInAdvance: 0,
        ...schedule,
      } as Schedule;
      return { ...s, ...initialState(s, today) } as any;
    };

    it('generates a template created yesterday whose occurrence the scheduler has not run yet', async () => {
      // Created on 12-12 with start 12-12: next 12-12. The scan did not run before midnight.
      const {
        generator,
        created: txns,
        store,
      } = setup(
        created({ frequency: 'month', startDate: '2026-12-12' }, '2026-12-12'),
      );
      expect(store.templates.get(1).nextDate).toBe('2026-12-12');
      await generator.generateDue();
      expect(txns.map((c) => c.date)).toEqual(['2026-12-12']);
      expect(store.templates.get(1)).toMatchObject({
        previousDate: '2026-12-12',
        nextDate: '2027-01-12',
        occurrencesCount: 1,
      });
    });

    it('catches up every missed occurrence of a past-due template on the next run', async () => {
      const { generator, created: txns } = setup(
        created({ frequency: 'day', startDate: '2026-12-10' }, '2026-12-10'),
      );
      await generator.generateDue();
      expect(txns.map((c) => c.date)).toEqual([
        '2026-12-10',
        '2026-12-11',
        '2026-12-12',
        '2026-12-13',
      ]);
    });

    it('a daily template created today with start yesterday generates today on the next run', async () => {
      const {
        generator,
        created: txns,
        store,
      } = setup(created({ frequency: 'day', startDate: '2026-12-12' }));
      await generator.generateDue();
      expect(txns.map((c) => c.date)).toEqual(['2026-12-13']);
      expect(store.templates.get(1).nextDate).toBe('2026-12-14');
    });

    it('a monthly template created today with start yesterday follows the no-back-fill policy', async () => {
      // Design note b4-recurring.md: first occurrence on or after max(start, today).
      const {
        generator,
        created: txns,
        store,
      } = setup(created({ frequency: 'month', startDate: '2026-12-12' }));
      await generator.generateDue();
      expect(txns).toHaveLength(0);
      expect(store.templates.get(1)).toMatchObject({
        nextDate: '2027-01-12',
        status: 'active',
      });
    });
  });

  describe('catching up several missed dates (today is 2026-12-13)', () => {
    const missed = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
    const cases = [
      {
        txnType: 'invoice',
        dateField: 'invoiceDate',
        payload: {
          customerId: 3,
          invoiceDate: '2026-12-10',
          dueDate: '2026-12-10',
          entries: [{ index: 1, itemId: 1, quantity: 1, rate: 100 }],
        },
      },
      {
        txnType: 'journal_entry',
        dateField: 'date',
        payload: {
          date: '2026-12-10',
          entries: [
            { index: 1, accountId: 1, debit: 50 },
            { index: 2, accountId: 2, credit: 50 },
          ],
        },
      },
    ];

    it.each(cases)(
      'posts a $txnType once per missed date, dated on it, and a second run adds nothing',
      async ({ txnType, dateField, payload }) => {
        const {
          generator,
          created: txns,
          store,
        } = setup({
          txnType,
          frequency: 'day',
          startDate: '2026-12-10',
          nextDate: '2026-12-10',
          triggerDate: '2026-12-10',
          payload: JSON.stringify(payload),
        } as any);

        await generator.generateDue();
        expect(txns.map((c) => c.date)).toEqual(missed);
        expect(txns.map((c) => c.payload[dateField])).toEqual(missed);
        expect(new Set(txns.map((c) => c.key)).size).toBe(missed.length);
        expect(store.runs).toHaveLength(missed.length);
        expect(store.templates.get(1)).toMatchObject({
          previousDate: '2026-12-13',
          nextDate: '2026-12-14',
          occurrencesCount: missed.length,
        });

        await generator.generateDue();
        expect(txns).toHaveLength(missed.length);
        expect(store.runs).toHaveLength(missed.length);
        expect(store.templates.get(1).occurrencesCount).toBe(missed.length);
      },
    );
  });
});
