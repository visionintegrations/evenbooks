import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Knex } from 'knex';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { retryOnDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';
import { IsolationLevel } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import {
  MAX_REASON_LENGTH,
  SystemAdminActor,
  SystemAdminAuditService,
} from './SystemAdminAudit.service';

/** A change that is not made. The code goes to the admin and to the audit. */
export class SystemAdminWriteRefused extends HttpException {
  constructor(
    readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
  ) {
    super({ errors: [{ statusCode: status, type: code, message }] }, status);
  }
}

export interface SystemAdminWrite {
  /** The name of the change in the audit, such as `company_creation.set`. */
  action: string;
  /** What is changed, or to what; as sent, so not checked yet. */
  target: unknown;
  /** The admin's reason; as sent, so not checked yet. */
  reason: unknown;
}

export interface SystemAdminWriteOptions {
  /** Take a change without a reason; one that is given still has a limit. */
  reasonOptional?: boolean;
  /**
   * READ COMMITTED: what is read after waiting for a lock is current, without
   * locking every row that is read.
   */
  readCommitted?: boolean;
  /**
   * Do the change again when the database ended it to resolve a deadlock. Only
   * when `change` writes nothing outside its transaction.
   */
  retryDeadlocks?: boolean;
}

/**
 * Every change through the system admin API goes through `run`. The change and
 * its audit row are written in one transaction: neither exists without the
 * other. A change that is refused or fails is rolled back and recorded too.
 */
@Injectable()
export class SystemAdminWriteService {
  private readonly logger = new Logger(SystemAdminWriteService.name);

  constructor(
    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
    private readonly audit: SystemAdminAuditService,
  ) {}

  /**
   * Runs `change` with the transaction it must write through. It refuses by
   * throwing `SystemAdminWriteRefused`.
   */
  async run<T>(
    actor: SystemAdminActor,
    { action, target, reason }: SystemAdminWrite,
    change: (trx: Knex.Transaction) => Promise<T>,
    options: SystemAdminWriteOptions = {},
  ): Promise<T> {
    const entry = { action, target: asText(target), reason: asText(reason) };
    try {
      assertReason(reason, options.reasonOptional);
      const work = () =>
        this.systemKnex.transaction(
          async (trx) => {
            const result = await change(trx);
            await this.audit.recordWrite(actor, entry, trx);
            return result;
          },
          options.readCommitted
            ? { isolationLevel: IsolationLevel.READ_COMMITTED }
            : undefined,
        );
      return await (options.retryDeadlocks ? retryOnDeadlock(work) : work());
    } catch (error) {
      if (error instanceof SystemAdminWriteRefused) {
        // Awaited, and a failure is raised: nothing goes unrecorded.
        await this.audit.recordRefusedWrite(actor, entry, error.code);
        throw error;
      }
      this.logger.error(
        `The system admin change ${action} failed: ${(error as Error)?.message}`,
      );
      await this.audit
        .recordRefusedWrite(actor, entry, 'failed')
        .catch((auditError) =>
          this.logger.error(
            `Could not record a failed system admin change: ${auditError?.message}`,
          ),
        );
      throw error;
    }
  }
}

/** Text to store for a value as it was sent; null when there is none. */
const asText = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).trim() || null
    : null;

function assertReason(reason: unknown, optional = false): void {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text && !optional) {
    throw new SystemAdminWriteRefused(
      'REASON_REQUIRED',
      'Give a reason for this change.',
    );
  }
  if (text.length > MAX_REASON_LENGTH) {
    throw new SystemAdminWriteRefused(
      'REASON_TOO_LONG',
      `The reason can have up to ${MAX_REASON_LENGTH} characters.`,
    );
  }
}
