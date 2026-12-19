import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  OB_FEEDBACK_ATTEMPTS,
  OB_FEEDBACK_QUEUE,
  OB_FEEDBACK_SEND_JOB,
  OB_FEEDBACK_SWEEP_JOB,
} from './Feedback.constants';

/** BullMQ waits for Redis without end; a caller must not. */
export const ENQUEUE_TIMEOUT_MS = 5_000;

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
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('Queueing timed out')),
        ENQUEUE_TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([this.add(feedbackId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private add(feedbackId: number) {
    return this.queue.add(
      OB_FEEDBACK_SEND_JOB,
      { feedbackId },
      {
        jobId: `ob-feedback-${feedbackId}`,
        removeOnComplete: true,
        removeOnFail: true,
        attempts: OB_FEEDBACK_ATTEMPTS,
        backoff: { type: 'custom' },
      },
    );
  }
}
