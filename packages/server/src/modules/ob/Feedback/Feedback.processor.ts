import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  OB_FEEDBACK_ATTEMPTS,
  OB_FEEDBACK_QUEUE,
  OB_FEEDBACK_SEND_JOB,
  OB_FEEDBACK_SWEEP_JOB,
} from './Feedback.constants';
import { FeedbackService } from './Feedback.service';

/** Sends stored feedback to GitHub and resends leftovers. */
@Processor(OB_FEEDBACK_QUEUE)
export class FeedbackProcessor extends WorkerHost {
  constructor(private readonly feedback: FeedbackService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === OB_FEEDBACK_SWEEP_JOB) {
      await this.feedback.resendUnsent();
      return;
    }
    if (job.name === OB_FEEDBACK_SEND_JOB) {
      const id = Number((job.data as { feedbackId?: unknown })?.feedbackId);
      if (!Number.isInteger(id) || id < 1) return;
      const attempts = job.opts?.attempts ?? OB_FEEDBACK_ATTEMPTS;
      await this.feedback.send(id, job.attemptsMade + 1 >= attempts);
    }
  }
}
