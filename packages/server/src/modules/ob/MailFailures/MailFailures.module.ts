import { Module } from '@nestjs/common';
import { MailModule } from '@/modules/Mail/Mail.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { MailFailuresService } from './MailFailures.service';
import { ObMailFailure } from './models/ObMailFailure.model';

/** Evenbooks: remembers the last emails that could not be sent. */
@Module({
  imports: [MailModule],
  providers: [InjectSystemModel(ObMailFailure), MailFailuresService],
  exports: [MailFailuresService],
})
export class ObMailFailuresModule {}
