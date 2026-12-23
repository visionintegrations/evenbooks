import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { ObMemberAccessModule } from '@/modules/ob/MemberAccess/MemberAccess.module';
import { ObSystemAdminModule } from '@/modules/ob/SystemAdmin/SystemAdmin.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { AccessEndedService } from './AccessEnded.service';
import { PeopleLocksService } from './PeopleLocks.service';
import { SystemPeopleController } from './SystemPeople.controller';
import { SystemPeopleService } from './SystemPeople.service';
import { SystemPeopleWritesService } from './SystemPeopleWrites.service';

/**
 * Evenbooks system admin: people across companies. Its routes are under
 * `ob/system`, so SystemAdminMiddleware covers them.
 */
@Module({
  imports: [ClsModule, ObMemberAccessModule, ObSystemAdminModule],
  controllers: [SystemPeopleController],
  providers: [
    InjectSystemModel(ApiKeyModel),
    AccessEndedService,
    PeopleLocksService,
    SystemPeopleService,
    SystemPeopleWritesService,
  ],
})
export class ObSystemPeopleModule {}
