import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService, ClsServiceManager } from 'nestjs-cls';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { RecurringStore } from './RecurringStore.service';
import { RecurringClock } from './RecurringClock.service';
import type { PendingRun } from './RecurringRun.context';
import {
  isDuplicateKey,
  isLockConflict,
  isTerminalError,
  MAX_OCCURRENCES_PER_PASS,
  RecurringError,
  recurringError,
  RecurringTxnType,
} from './RecurringTransactions.types';
import { advance, Schedule, toDateString } from './schedule';
import { buildOccurrencePayload, generatedNumber, txnSpec } from './txn-types';
import {
  CREATOR_GATE,
  CreatorGate,
  creatorDenied,
} from './RecurringCreatorGate.service';

/** Creates one engine transaction for a template run; returns its id. */
export interface TxnCreator {
  create(
    template: ObRecurringTemplate,
    payload: Record<string, any>,
    run: PendingRun,
  ): Promise<number>;
}
export const TXN_CREATOR = Symbol('ObRecurringTxnCreator');

export interface GeneratedTxn {
  txnType: RecurringTxnType;
  txnId: number;
  occurrenceDate: string;
}

type OccurrenceResult =
  | { status: 'generated'; txnId: number; occurrenceDate: string }
  | { status: 'already'; occurrenceDate: string }
  | { status: 'retry' }
  | { status: 'not_due' };

/** Attempts per run-now call when concurrent callers keep taking the next occurrence. */
const RUN_NOW_ATTEMPTS = 8;

/**
 * Run-now calls on one template queue behind each other in THIS PROCESS only, so a burst of clicks
 * becomes consecutive occurrences instead of racing on one run key. This is a convenience, not the
 * guard: across processes the unique (template, occurrence) run key, the lock-conflict retry and the
 * compare-and-set advance keep generation exactly-once.
 */
const runNowChains = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = runNowChains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  runNowChains.set(key, tail);
  void tail.then(() => {
    if (runNowChains.get(key) === tail) runNowChains.delete(key);
  });
  return next;
}

function tenantKey(templateId: number): string {
  let org: unknown;
  try {
    org = ClsServiceManager.getClsService()?.get('organizationId');
  } catch {
    org = undefined;
  }
  return `${org ?? '-'}:${templateId}`;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const scheduleOf = (t: ObRecurringTemplate): Schedule => ({
  scheduleType: t.scheduleType,
  frequency: t.frequency,
  repeatInterval: t.repeatInterval,
  startDate: toDateString(t.startDate),
  endDate: toDateString(t.endDate),
  maxOccurrences: t.maxOccurrences,
  daysInAdvance: t.daysInAdvance,
  remindDaysBefore: t.remindDaysBefore,
});

export const errorMessage = (e: any): string => {
  if (e?.name === 'NotFoundError') {
    return 'RECORD_NOT_FOUND: A contact, item or account this template uses no longer exists. Edit the template.';
  }
  const type = e?.errorType || e?.type;
  const msg =
    e?.response?.message && typeof e.response.message !== 'string'
      ? JSON.stringify(e.response.message)
      : e?.message;
  return [type, msg].filter(Boolean).join(': ') || 'Failed to generate.';
};

/**
 * Evenbooks B4: turns templates into engine transactions. Idempotency comes from the run row the
 * `onCreated` subscriber inserts inside the engine's own transaction (unique per template occurrence)
 * plus a compare-and-set schedule advance. No lock or outer transaction is held around the engine call.
 */
@Injectable()
export class RecurringGenerator {
  private readonly logger = new Logger(RecurringGenerator.name);

  constructor(
    private readonly store: RecurringStore,
    @Inject(TXN_CREATOR) private readonly creator: TxnCreator,
    private readonly clock: RecurringClock,
    @Inject(CREATOR_GATE) private readonly creatorGate: CreatorGate,
    private readonly cls: ClsService,
  ) {}

  /** Generates every due occurrence of every due Scheduled template of the current tenant. */
  public async generateDue(): Promise<number> {
    const today = await this.clock.today();
    const ids = await this.store.dueTemplateIds(today);
    let generated = 0;
    for (const id of ids) {
      const creatorId = await this.creatorMayGenerate(id);
      if (creatorId == null) continue;
      generated += await this.asUser(creatorId, () =>
        this.generateDueFor(id, today),
      );
    }
    return generated;
  }

  /** Runs `fn` with the CLS user set to `userId`, then restores the previous user. */
  private async asUser<T>(userId: number, fn: () => Promise<T>): Promise<T> {
    const previous = this.cls.get('userId');
    this.cls.set('userId', userId);
    try {
      return await fn();
    } finally {
      this.cls.set('userId', previous);
    }
  }

  private async generateDueFor(id: number, today: string): Promise<number> {
    let generated = 0;
    for (let i = 0; i < MAX_OCCURRENCES_PER_PASS; i++) {
      let result: OccurrenceResult;
      try {
        result = await this.generateOccurrence(id, today, false);
      } catch (e) {
        const message = errorMessage(e);
        if (isTerminalError(e)) {
          // Retrying cannot help until someone fixes the data: pause and show why.
          this.logger.warn(`Recurring template ${id} paused: ${message}`);
          await this.store.pauseWithError(id, message);
        } else {
          this.logger.warn(`Recurring template ${id} failed: ${message}`);
          await this.store.recordFailure(id, message);
        }
        break;
      }
      if (result.status === 'not_due') break;
      if (result.status === 'retry') await pause(50);
      if (result.status === 'generated') generated++;
    }
    return generated;
  }

  /**
   * The scheduler runs as the owner, so the template creator's own permission gates generation: a
   * creator who was removed, inactivated or lost Create on the type pauses the template with the reason.
   * A failing check is transient (counted, retried next scan).
   */
  private async creatorMayGenerate(id: number): Promise<number | null> {
    try {
      const t = await this.store.findTemplate(id);
      if (!t) return null;
      const reason = await this.creatorGate.denyReason(t);
      if (!reason && t.createdBy) return Number(t.createdBy);
      const why =
        reason ?? creatorDenied('The template has no recorded creator.');
      this.logger.warn(`Recurring template ${id} paused: ${why}`);
      await this.store.pauseWithError(id, why);
    } catch (e) {
      const message = errorMessage(e);
      this.logger.warn(
        `Recurring template ${id} creator check failed: ${message}`,
      );
      await this.store.recordFailure(id, message);
    }
    return null;
  }

  /** Generates the next occurrence now, before its date (Scheduled and Reminder templates). */
  public runNext(templateId: number): Promise<GeneratedTxn> {
    return serialized(tenantKey(templateId), () => this.runNextNow(templateId));
  }

  private async runNextNow(templateId: number): Promise<GeneratedTxn> {
    for (let i = 0; i < RUN_NOW_ATTEMPTS; i++) {
      const t = await this.mustFind(templateId);
      if (t.scheduleType === 'unscheduled') {
        throw recurringError(RecurringError.UNSCHEDULED);
      }
      if (t.status === 'paused') throw recurringError(RecurringError.PAUSED);
      if (t.status === 'completed' || !t.nextDate) {
        throw recurringError(RecurringError.COMPLETED);
      }
      const result = await this.generateOccurrence(templateId, null, true);
      if (result.status === 'generated') {
        return {
          txnType: t.txnType,
          txnId: result.txnId,
          occurrenceDate: result.occurrenceDate,
        };
      }
      // Someone else generated that occurrence first, or a lock conflict rolled ours back: back off, try again.
      if (result.status === 'retry' || result.status === 'already') {
        await pause(25 + Math.random() * 75);
      }
    }
    throw recurringError(RecurringError.ALREADY_GENERATED);
  }

  /** "Use": one transaction from the template, dated `date` (default today). The schedule is untouched. */
  public async use(templateId: number, date?: string): Promise<GeneratedTxn> {
    const t = await this.mustFind(templateId);
    const day = toDateString(date) ?? (await this.clock.today());
    const suffix = randomUUID().replace(/-/g, '').slice(0, 4);
    const run: PendingRun = {
      templateId: t.id,
      txnType: t.txnType,
      occurrenceKey: `use:${randomUUID()}`,
      occurrenceDate: day,
      kind: 'manual',
    };
    const txnId = await this.creator.create(
      t,
      this.occurrencePayload(t, day, suffix),
      run,
    );
    return { txnType: t.txnType, txnId, occurrenceDate: day };
  }

  private async mustFind(id: number): Promise<ObRecurringTemplate> {
    const t = await this.store.findTemplate(id);
    if (!t) throw recurringError(RecurringError.NOT_FOUND);
    return t;
  }

  private occurrencePayload(
    t: ObRecurringTemplate,
    date: string,
    suffix?: string,
  ): Record<string, any> {
    const spec = txnSpec(t.txnType);
    const number =
      spec.numbering === 'generated'
        ? generatedNumber(t.id, date, suffix)
        : undefined;
    return buildOccurrencePayload(
      t.txnType,
      JSON.parse(t.payload || '{}'),
      date,
      number,
    );
  }

  /**
   * Generates the template's next occurrence when due (`today` given) or unconditionally (`force`).
   * A run that already exists for the occurrence is not created again; the schedule is only advanced.
   */
  private async generateOccurrence(
    templateId: number,
    today: string | null,
    force: boolean,
  ): Promise<OccurrenceResult> {
    const t = await this.store.findTemplate(templateId);
    const occurrence = toDateString(t?.nextDate);
    const trigger = toDateString(t?.triggerDate);
    if (!t || t.status !== 'active' || !occurrence)
      return { status: 'not_due' };
    if (
      !force &&
      (t.scheduleType !== 'scheduled' || !trigger || trigger > today)
    ) {
      return { status: 'not_due' };
    }

    let txnId: number | null = null;
    if (!(await this.store.runExists(t.id, occurrence))) {
      try {
        txnId = await this.creator.create(
          t,
          this.occurrencePayload(t, occurrence),
          {
            templateId: t.id,
            txnType: t.txnType,
            occurrenceKey: occurrence,
            occurrenceDate: occurrence,
            kind: 'scheduled',
          },
        );
      } catch (e) {
        // Only our run row's unique key means "already generated"; any other duplicate is a real failure.
        // A deadlock or lock wait on that key rolled the engine's transaction back: nothing was created.
        const conflict = isLockConflict(e);
        if (!conflict && !isDuplicateKey(e)) throw e;
        if (!(await this.store.runExists(t.id, occurrence))) {
          if (conflict) return { status: 'retry' };
          throw e;
        }
      }
    }

    const count = await this.store.scheduledRunCount(t.id);
    await this.store.advance(
      t.id,
      occurrence,
      advance(scheduleOf(t), occurrence, count),
      count,
    );
    return txnId
      ? { status: 'generated', txnId, occurrenceDate: occurrence }
      : { status: 'already', occurrenceDate: occurrence };
  }
}
