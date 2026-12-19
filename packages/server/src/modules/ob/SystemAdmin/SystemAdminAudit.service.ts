import { Inject, Injectable, Logger } from '@nestjs/common';
import { ObSystemAudit } from './models/ObSystemAudit.model';

export type SystemAdminRefusal =
  | 'host'
  | 'ip'
  | 'not_listed'
  | 'email_mismatch'
  | 'inactive'
  | 'unverified'
  | 'no_two_factor';

export interface SystemAdminActor {
  userId: number;
  email: string;
  ip: string;
}

const HOUR_MS = 60 * 60 * 1000;

/** Refusal rows written per hour over all users. */
export const MAX_REFUSALS_PER_HOUR = 200;

/**
 * Writes `ob_system_audit`. Uses are always recorded; refusals are limited to
 * one row per user and reason per clock hour, and to a total per hour.
 */
@Injectable()
export class SystemAdminAuditService {
  private readonly logger = new Logger(SystemAdminAuditService.name);
  private hour = -1;
  private capped = false;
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

  /** Never throws: a failed write is logged and the refusal stands. */
  async recordRefusal(
    actor: SystemAdminActor,
    reason: SystemAdminRefusal,
  ): Promise<void> {
    const now = new Date();
    const hour = Math.floor(now.getTime() / HOUR_MS);

    if (hour !== this.hour) {
      this.hour = hour;
      this.capped = false;
      this.seen.clear();
    }
    const throttleKey = `${actor.userId}:${reason}:${hour}`;

    if (this.capped || this.seen.has(throttleKey)) {
      return;
    }
    this.seen.add(throttleKey);
    this.writing = this.writing.then(() =>
      this.writeRefusal(actor, reason, throttleKey, now, hour),
    );
    await this.writing;
  }

  private async writeRefusal(
    actor: SystemAdminActor,
    reason: SystemAdminRefusal,
    throttleKey: string,
    now: Date,
    hour: number,
  ): Promise<void> {
    if (this.capped && this.hour === hour) {
      return;
    }
    try {
      const written = await this.auditModel
        .query()
        .where('outcome', 'refused')
        .where('createdAt', '>=', new Date(hour * HOUR_MS))
        .resultSize();

      if (written >= MAX_REFUSALS_PER_HOUR) {
        if (this.hour === hour && !this.capped) {
          this.capped = true;
          this.logger.warn('System admin refusals reached the hourly limit.');
        }
        return;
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
      this.seen.delete(throttleKey);
      this.logger.error(
        `Could not record a system admin refusal: ${(error as Error)?.message}`,
      );
    }
  }
}
