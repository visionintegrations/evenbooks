import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { Knex } from 'knex';
import { ObSystemAudit } from './models/ObSystemAudit.model';

export type SystemAdminRefusal =
  | 'host'
  | 'ip'
  | 'not_listed'
  | 'email_mismatch'
  | 'inactive'
  | 'unverified'
  | 'no_two_factor'
  | 'old_session';

export interface SystemAdminActor {
  userId: number;
  email: string;
  ip: string;
}

/** A change as it goes into the audit. */
export interface SystemAdminWriteEntry {
  action: string;
  target: string | null;
  reason: string | null;
}

/** The sizes of the columns. */
export const MAX_REASON_LENGTH = 255;
const MAX_TARGET_LENGTH = 120;

const HOUR_MS = 60 * 60 * 1000;

/** Refusal rows written per hour over all users who are not listed admins. */
export const MAX_REFUSALS_PER_HOUR = 200;

/** Refusal rows written per hour for one user and reason, listed or not. */
export const MAX_REFUSALS_PER_USER_AND_REASON = 20;

/** User ids that have an entry in the admin setting. */
type ListedAdmins = Pick<ReadonlyMap<number, unknown>, 'has' | 'keys'>;

/** A limit on refusal rows per hour. */
interface Limit {
  key: string;
  max: number;
  /** The log line when it is reached; none for ordinary accounts. */
  warning?: string;
  /** The rows of this hour that count toward it. */
  written: () => Promise<number>;
}

/**
 * Writes `ob_system_audit`. Uses are always recorded. Refusals are limited to
 * one row per user, reason and address per clock hour, and to a number of rows
 * per user and reason. Ordinary accounts also share a total per hour; listed
 * admin ids are outside that total, so there is always room for them.
 */
@Injectable()
export class SystemAdminAuditService {
  private readonly logger = new Logger(SystemAdminAuditService.name);
  private hour = -1;
  /** Rows accepted this hour, by limit key. */
  private readonly accepted = new Map<string, number>();
  private readonly seen = new Set<string>();
  /** Refusals are written one at a time, so the hourly total holds. */
  private writing: Promise<void> = Promise.resolve();

  constructor(
    @Inject(ObSystemAudit.name)
    private readonly auditModel: typeof ObSystemAudit,
  ) {}

  /** Throws when the row can't be written, so nothing goes unrecorded. */
  async recordUse(
    actor: SystemAdminActor,
    action: string,
    reason: string | null = null,
  ): Promise<void> {
    await this.auditModel.query().insert({
      ...actor,
      outcome: 'allowed',
      action,
      reason,
      createdAt: new Date(),
    });
  }

  /** A change that is made, in the change's own transaction. */
  async recordWrite(
    actor: SystemAdminActor,
    entry: SystemAdminWriteEntry,
    trx: Knex.Transaction,
  ): Promise<void> {
    await this.auditModel.query(trx).insert({
      ...actor,
      ...storable(entry),
      outcome: 'allowed',
      createdAt: new Date(),
    });
  }

  /** A change by an admin that is not made. Throws when it can't be written. */
  async recordRefusedWrite(
    actor: SystemAdminActor,
    entry: SystemAdminWriteEntry,
    refusalCode: string,
  ): Promise<void> {
    await this.auditModel.query().insert({
      ...actor,
      ...storable(entry),
      outcome: 'refused',
      refusalCode,
      createdAt: new Date(),
    });
  }

  /** Never throws: a failed write is logged and the refusal stands. */
  async recordRefusal(
    actor: SystemAdminActor,
    reason: SystemAdminRefusal,
    listed: ListedAdmins,
  ): Promise<void> {
    const now = new Date();
    const hour = Math.floor(now.getTime() / HOUR_MS);

    if (hour !== this.hour) {
      this.hour = hour;
      this.accepted.clear();
      this.seen.clear();
    }
    const throttleKey = `${actor.userId}:${reason}:${hashIp(actor.ip)}:${hour}`;
    const limits = this.limitsFor(actor, reason, listed, hour);

    // Checked and counted before the write waits its turn, so refusals that
    // arrive together are bounded in memory too.
    if (
      this.seen.has(throttleKey) ||
      limits.some((limit) => this.count(limit) >= limit.max)
    ) {
      return;
    }
    this.seen.add(throttleKey);
    for (const limit of limits) {
      this.accepted.set(limit.key, this.count(limit) + 1);
      // Reached here, or in the database (see writeRefusal): said once.
      if (this.count(limit) === limit.max) this.warnReached(limit);
    }
    this.writing = this.writing.then(() =>
      this.writeRefusal(actor, reason, throttleKey, limits, now, hour),
    );
    await this.writing;
  }

  private count({ key }: Limit): number {
    return this.accepted.get(key) ?? 0;
  }

  private warnReached({ warning }: Limit): void {
    if (warning) this.logger.warn(warning);
  }

  private limitsFor(
    { userId }: SystemAdminActor,
    reason: SystemAdminRefusal,
    listed: ListedAdmins,
    hour: number,
  ): Limit[] {
    const refusals = () =>
      this.auditModel
        .query()
        .where('outcome', 'refused')
        // Refused changes are not refused access.
        .whereNull('refusalCode')
        .where('createdAt', '>=', new Date(hour * HOUR_MS));
    const isListed = listed.has(userId);
    const perUser: Limit = {
      key: `${userId}:${reason}`,
      max: MAX_REFUSALS_PER_USER_AND_REASON,
      warning: isListed
        ? `System admin refusals of user ${userId} (${reason}) reached the hourly limit.`
        : undefined,
      written: () => refusals().where({ userId, reason }).resultSize(),
    };
    if (isListed) {
      return [perUser];
    }
    const total: Limit = {
      key: 'total',
      max: MAX_REFUSALS_PER_HOUR,
      warning: 'System admin refusals reached the hourly limit.',
      written: () =>
        refusals()
          .whereNotIn('userId', [...listed.keys()])
          .resultSize(),
    };
    return [perUser, total];
  }

  private async writeRefusal(
    actor: SystemAdminActor,
    reason: SystemAdminRefusal,
    throttleKey: string,
    limits: Limit[],
    now: Date,
    hour: number,
  ): Promise<void> {
    try {
      // The database also counts what was written before a restart and by
      // other server instances.
      for (const limit of limits) {
        if ((await limit.written()) >= limit.max) {
          if (this.hour === hour && this.count(limit) < limit.max) {
            this.accepted.set(limit.key, limit.max);
            this.warnReached(limit);
          }
          return;
        }
      }
      await this.auditModel
        .query()
        .insert({
          ...actor,
          outcome: 'refused',
          action: 'access',
          reason,
          throttleKey,
          createdAt: now,
        })
        .onConflict('throttleKey')
        .ignore();
    } catch (error) {
      // Give the room back, unless the hour (and with it the counts) is over.
      if (this.seen.delete(throttleKey)) {
        for (const limit of limits) {
          this.accepted.set(limit.key, this.count(limit) - 1);
        }
      }
      this.logger.error(
        `Could not record a system admin refusal: ${(error as Error)?.message}`,
      );
    }
  }
}

const storable = ({ action, target, reason }: SystemAdminWriteEntry) => ({
  action,
  target: fitText(target, MAX_TARGET_LENGTH),
  reason: fitText(reason, MAX_REASON_LENGTH),
});

/** Fits the column: its length, and only characters of up to three bytes. */
export const fitText = (text: string | null, length: number): string | null =>
  text?.replace(/[\u{10000}-\u{10FFFF}]/gu, '\uFFFD').slice(0, length) ?? null;

/** A fixed length, so the throttle key fits its column for any address. */
const hashIp = (ip: string): string =>
  createHash('sha256').update(ip).digest('hex').slice(0, 16);
