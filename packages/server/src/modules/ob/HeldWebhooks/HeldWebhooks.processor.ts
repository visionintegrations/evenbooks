import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Scope } from '@nestjs/common';
import { Job } from 'bullmq';
import { UseCls } from 'nestjs-cls';
import { HeldWebhookReplayService } from './HeldWebhookReplay.service';
import {
  HeldWebhooksQueue,
  OB_HELD_WEBHOOKS_QUEUE,
  OB_HELD_WEBHOOKS_REPLAY_JOB,
  OB_HELD_WEBHOOKS_SCAN_JOB,
} from './HeldWebhooksQueue.service';

/** Evenbooks: applies provider events that were held for a company. */
@Processor({ name: OB_HELD_WEBHOOKS_QUEUE, scope: Scope.REQUEST })
export class HeldWebhooksProcessor extends WorkerHost {
  constructor(
    private readonly queue: HeldWebhooksQueue,
    private readonly replays: HeldWebhookReplayService,
  ) {
    super();
  }

  @UseCls()
  async process(job: Job): Promise<void> {
    if (job.name === OB_HELD_WEBHOOKS_SCAN_JOB) {
      await this.queue.scan();
    } else if (job.name === OB_HELD_WEBHOOKS_REPLAY_JOB) {
      await this.replays.replay(job.data.tenantId);
    }
  }
}
