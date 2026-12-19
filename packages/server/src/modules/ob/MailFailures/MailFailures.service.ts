import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { MailTransporter } from '@/modules/Mail/MailTransporter.service';
import { addressDomain, describeMailError } from './MailFailures.rules';
import { ObMailFailure } from './models/ObMailFailure.model';

/** The newest rows that are kept. */
export const MAX_MAIL_FAILURES = 200;

/** Failures waiting to be written. More than this at once are not kept. */
export const MAX_WAITING_MAIL_FAILURES = 50;

/**
 * Keeps the last emails that could not be sent, in `ob_mail_failures`. Every
 * email of the app goes through `MailTransporter`, so it listens there. A
 * retried email has a row for each attempt that failed.
 */
@Injectable()
export class MailFailuresService implements OnModuleInit {
  private readonly logger = new Logger(MailFailuresService.name);
  private waiting = 0;
  /** Written one at a time, so a mail outage takes one connection at most. */
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly transporter: MailTransporter,
    @Inject(ObMailFailure.name)
    private readonly failureModel: typeof ObMailFailure,
  ) {}

  onModuleInit() {
    this.transporter.onFailure((error, to) => void this.record(error, to));
  }

  /** Never throws. The sender does not wait for it. */
  record(error: unknown, to: unknown): Promise<void> {
    if (this.waiting >= MAX_WAITING_MAIL_FAILURES) {
      return Promise.resolve();
    }
    const row = {
      ...describeMailError(error),
      recipientDomain: addressDomain(to),
      createdAt: new Date(),
    };
    this.waiting += 1;
    this.writing = this.writing
      .then(() => this.write(row))
      .catch((writeError) =>
        this.logger.error(
          `Could not record a mail failure: ${(writeError as Error)?.message}`,
        ),
      )
      .finally(() => {
        this.waiting -= 1;
      });
    return this.writing;
  }

  /** The last failures, newest first. */
  async findLast(count: number): Promise<ObMailFailure[]> {
    return this.failureModel.query().orderBy('id', 'desc').limit(count);
  }

  private async write(row: Partial<ObMailFailure>): Promise<void> {
    const { id } = await this.failureModel.query().insert(row);
    await this.failureModel
      .query()
      .delete()
      .where('id', '<=', Number(id) - MAX_MAIL_FAILURES);
  }
}
