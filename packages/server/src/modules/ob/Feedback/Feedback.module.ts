import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObFeedback } from './models/ObFeedback.model';
import { OB_FEEDBACK_QUEUE } from './Feedback.constants';
import { readFeedbackConfig } from './Feedback.rules';
import { GithubIssueClient } from './GithubIssueClient';
import {
  FEEDBACK_ENV,
  FEEDBACK_ISSUE_CLIENT,
  FeedbackService,
} from './Feedback.service';
import { FeedbackRateLimiter } from './FeedbackRateLimiter.service';
import { FeedbackQueue } from './FeedbackQueue.service';
import { FeedbackProcessor } from './Feedback.processor';
import { FeedbackController } from './Feedback.controller';

/**
 * Evenbooks beta feedback button: stores each message, then opens a GitHub
 * issue through a queue with retries. Off unless FEEDBACK_GITHUB_TOKEN and
 * FEEDBACK_GITHUB_REPO are both set. See docs/evenbooks/FEEDBACK.md.
 */
@Module({
  imports: [BullModule.registerQueue({ name: OB_FEEDBACK_QUEUE })],
  controllers: [FeedbackController],
  providers: [
    InjectSystemModel(ObFeedback),
    { provide: FEEDBACK_ENV, useValue: () => process.env },
    {
      provide: FEEDBACK_ISSUE_CLIENT,
      useFactory: () =>
        new GithubIssueClient(() => readFeedbackConfig(process.env)),
    },
    FeedbackRateLimiter,
    FeedbackQueue,
    FeedbackService,
    FeedbackProcessor,
  ],
  exports: [FeedbackService],
})
export class ObFeedbackModule {}
