import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { isDuplicateKeyError } from '@/modules/ob/Payments/Payments.claim';
import { ObHeldWebhook } from './models/ObHeldWebhook.model';
import { TenantSuspensionService } from './TenantSuspension.service';

/** Emitted when a company may have held events to apply, with its tenant id. */
export const HELD_WEBHOOKS_READY_EVENT = 'ob.held-webhooks.ready';

export interface HeldWebhooksReadyPayload {
  tenantId: number;
}

export interface WebhookToHold {
  tenantId: number;
  /** Which webhook it came from, such as `payments:stripe`. */
  source: string;
  /** The provider's id: one row per source and event, however often it arrives. */
  eventId: string;
  /** Events with the same key (one payment) are applied in order. */
  orderKey: string;
  /** When it happened at the provider. */
  occurredAt: Date;
  /** Only what applying it needs. */
  payload: object;
  /** The order doesn't matter: held during a suspension, never behind others. */
  unordered?: boolean;
}

/** What the operator sees of the held events of a company. */
export interface HeldWebhookCounts {
  /** Not tried yet, or behind a failed one. */
  waiting: number;
  /** Tried, could not be applied, and tried again later. */
  failed: number;
}

const MINUTE = 60 * 1000;
const MAX_RETRY_DELAY = 6 * 60 * MINUTE;

/** 1, 2, 4, ... minutes, at most 6 hours. */
export const retryDelay = (attempts: number): number =>
  Math.min(MINUTE * 2 ** Math.min(attempts - 1, 20), MAX_RETRY_DELAY);

/**
 * A short code for an error. Never its message, which can hold the values of
 * a query and so details of a payment.
 */
export const errorCode = (error: unknown): string => {
  const e = (error ?? {}) as Record<string, any>;
  const code = [e.errorType, e.code, e.nativeError?.code, e.name].find(
    (value) => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value),
  );
  return code ?? 'Error';
};

/**
 * Provider events of a suspended company. A webhook calls `hold` with the
 * verified event before it changes anything in the company.
 *
 * `hold` locks the company's row, the one a suspend and a reactivate lock, so
 * it sees the state before or after them: an event is either stored before the
 * reactivation looks for stored events, or not held. The lock is released
 * before the event is applied, so an event that was let through just before a
 * suspend finishes, like any other request.
 *
 * `webhooks/stripe-billing` does not ask: it changes the company's plan in the
 * system database, never its books, and the plan must stay correct.
 */
@Injectable()
export class HeldWebhooksService {
  private readonly logger = new Logger(HeldWebhooksService.name);

  constructor(
    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
    @Inject(ObHeldWebhook.name)
    private readonly heldModel: typeof ObHeldWebhook,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    private readonly suspensions: TenantSuspensionService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Stores the event and returns true when it must not be applied now: the
   * company is suspended, or older events of the same payment still wait.
   * Throws a 503, so the provider sends it again, when the state can't be read
   * or the event can't be stored.
   */
  async hold(event: WebhookToHold): Promise<boolean> {
    let decision: 'apply' | 'suspended' | 'queued';
    try {
      decision = await this.systemKnex.transaction((trx) =>
        this.decide(event, trx),
      );
    } catch (error) {
      this.logger.error(
        `Could not check or store ${event.source} event ${event.eventId}: ${errorCode(error)}`,
      );
      const message = 'Send this event again later.';
      throw new ServiceUnavailableException({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message,
        errors: [{ type: 'WEBHOOK_NOT_STORED', message }],
      });
    }
    if (decision === 'queued') this.announce(event.tenantId);
    return decision !== 'apply';
  }

  /** Asks for the held events of a company to be applied. */
  announce(tenantId: number): void {
    const payload: HeldWebhooksReadyPayload = { tenantId };
    this.eventEmitter.emit(HELD_WEBHOOKS_READY_EVENT, payload);
  }

  /**
   * Makes every failed event of a company due at once. Updates by id, so it
   * locks a row before its index entries, as `remove` does: in the opposite
   * order the two can deadlock.
   */
  async retryNow(tenantId: number, trx?: Knex.Transaction): Promise<void> {
    const rows = await this.heldModel
      .query(trx)
      .select('id')
      .where({ tenantId })
      .whereNotNull('nextAttemptAt');
    if (!rows.length) return;
    await this.heldModel
      .query(trx)
      .whereIn(
        'id',
        rows.map((row) => row.id),
      )
      .patch({ nextAttemptAt: null });
  }

  /** How many events each company has here. Companies without any are left out. */
  async countByTenant(): Promise<Map<number, HeldWebhookCounts>> {
    const rows = (await this.heldModel
      .query()
      .select('tenantId', 'status')
      .count('id as total')
      .groupBy('tenantId', 'status')) as unknown as {
      tenantId: number;
      status: ObHeldWebhook['status'];
      total: number | string;
    }[];
    const counts = new Map<number, HeldWebhookCounts>();
    for (const { tenantId, status, total } of rows) {
      const id = Number(tenantId);
      const count = counts.get(id) ?? { waiting: 0, failed: 0 };
      count[status] = Number(total);
      counts.set(id, count);
    }
    return counts;
  }

  /** The companies that are not suspended and have an event that is due. */
  async findDueTenantIds(): Promise<number[]> {
    const rows = await this.heldModel
      .query()
      .distinct('tenantId')
      .where((query) =>
        query
          .whereNull('nextAttemptAt')
          .orWhere('nextAttemptAt', '<=', new Date()),
      );
    const ids = rows.map((row) => Number(row.tenantId));
    const suspended = await this.suspensions.findSuspendedIds(ids);
    return ids.filter((id) => !suspended.has(id));
  }

  async findOrderKeys(tenantId: number): Promise<string[]> {
    const rows = await this.heldModel
      .query()
      .distinct('orderKey')
      .where({ tenantId });
    return rows.map((row) => row.orderKey);
  }

  /** The event to apply next: providers can deliver out of order. */
  async findNext(
    tenantId: number,
    orderKey: string,
  ): Promise<ObHeldWebhook | undefined> {
    return this.heldModel
      .query()
      .where({ tenantId, orderKey })
      .orderBy('occurredAt')
      .orderBy('id')
      .first();
  }

  /** After it is applied: nothing of it is kept here. */
  async remove(id: number): Promise<void> {
    await this.heldModel.query().where({ id }).delete();
  }

  /** Keeps a failed event, and the later ones of its payment behind it. */
  async recordFailure(held: ObHeldWebhook, error: unknown): Promise<void> {
    const attempts = held.attempts + 1;
    await this.heldModel
      .query()
      .where({ id: held.id })
      .patch({
        status: 'failed',
        attempts,
        lastError: errorCode(error),
        nextAttemptAt: new Date(Date.now() + retryDelay(attempts)),
      });
  }

  private async decide(event: WebhookToHold, trx: Knex.Transaction) {
    const { tenantId, source, eventId, orderKey, unordered } = event;
    // First, before any plain read: the first one fixes what every later plain
    // read in this transaction sees, so it must come after the wait. Shared,
    // so webhooks don't wait for each other.
    await this.tenantModel
      .query(trx)
      .select('id')
      .findById(tenantId)
      .forShare()
      .throwIfNotFound();

    const suspension = await this.suspensions.find(tenantId, trx);
    if (!suspension) {
      const older =
        !unordered &&
        (await this.heldModel
          .query(trx)
          .select('id')
          .where({ tenantId, orderKey })
          .first());
      if (!older) return 'apply' as const;
    }
    try {
      await this.heldModel.query(trx).insert({
        tenantId,
        source,
        eventId,
        orderKey,
        payload: JSON.stringify(event.payload),
        occurredAt: event.occurredAt,
        receivedAt: new Date(),
        status: 'waiting',
        attempts: 0,
      });
    } catch (error) {
      // Delivered again: the first one is stored.
      if (!isDuplicateKeyError(error)) throw error;
    }
    return suspension ? ('suspended' as const) : ('queued' as const);
  }
}
