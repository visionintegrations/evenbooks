import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  OB_FEEDBACK_ATTEMPTS,
  OB_FEEDBACK_QUEUE,
  OB_FEEDBACK_SEND_JOB,
  OB_FEEDBACK_SWEEP_JOB,
} from './Feedback.constants';

/** Sends go through the queue with retries; a repeatable sweep resends leftovers. */
@Injectable()
export class FeedbackQueue implements OnApplicationBootstrap {
  private readonly logger = new Logger(FeedbackQueue.name);

  constructor(@InjectQueue(OB_FEEDBACK_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.add(
        OB_FEEDBACK_SWEEP_JOB,
        {},
        {
          repeat: { pattern: '*/15 * * * *' },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch {
      this.logger.error('Failed to register the feedback sweep job');
    }
  }

  /** One job per row: the job id stops a second copy while one is waiting. */
  async enqueue(feedbackId: number): Promise<void> {
    await this.queue.add(
      OB_FEEDBACK_SEND_JOB,
      { feedbackId },
      {
        jobId: `ob-feedback-${feedbackId}`,
        removeOnComplete: true,
        removeOnFail: true,
        attempts: OB_FEEDBACK_ATTEMPTS,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    );
  }
}
