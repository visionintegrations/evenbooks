import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import {
  HELD_WEBHOOKS_READY_EVENT,
  HeldWebhooksReadyPayload,
  HeldWebhooksService,
} from '@/modules/ob/TenantSuspension/HeldWebhooks.service';

export const OB_HELD_WEBHOOKS_QUEUE = 'ob-held-webhooks';
/** Finds the companies with held events that are due. */
export const OB_HELD_WEBHOOKS_SCAN_JOB = 'scan';
/** Applies the held events of one company. */
export const OB_HELD_WEBHOOKS_REPLAY_JOB = 'replay';

/**
 * Starts the replay of held events: at once after a reactivation, and from a
 * scan every minute. The table, not the queue, knows what is left to do, so a
 * lost job only means waiting for the next scan.
 */
@Injectable()
export class HeldWebhooksQueue implements OnApplicationBootstrap {
  private readonly logger = new Logger(HeldWebhooksQueue.name);

  constructor(
    @InjectQueue(OB_HELD_WEBHOOKS_QUEUE) private readonly queue: Queue,
    private readonly held: HeldWebhooksService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.add(
        OB_HELD_WEBHOOKS_SCAN_JOB,
        {},
        {
          repeat: { pattern: '* * * * *' },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      this.logger.error(
        `Could not register the scan for held events: ${(error as Error)?.message}`,
      );
    }
  }

  @OnEvent(HELD_WEBHOOKS_READY_EVENT)
  async onReady({ tenantId }: HeldWebhooksReadyPayload): Promise<void> {
    try {
      await this.enqueue(tenantId);
    } catch (error) {
      this.logger.error(
        `Could not start the replay of held events; the scan will: ${(error as Error)?.message}`,
      );
    }
  }

  async scan(): Promise<void> {
    for (const tenantId of await this.held.findDueTenantIds()) {
      // One job of the scan per company until it is done.
      await this.enqueue(tenantId, `scan-${tenantId}`);
    }
  }

  private async enqueue(tenantId: number, dedupeId?: string): Promise<void> {
    await this.queue.add(
      OB_HELD_WEBHOOKS_REPLAY_JOB,
      { tenantId },
      {
        removeOnComplete: true,
        removeOnFail: true,
        ...(dedupeId ? { deduplication: { id: dedupeId } } : {}),
      },
    );
  }
}
