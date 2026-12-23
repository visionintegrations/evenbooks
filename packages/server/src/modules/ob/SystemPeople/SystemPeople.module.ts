import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { ObMemberAccessModule } from '@/modules/ob/MemberAccess/MemberAccess.module';
import { ObSystemAdminModule } from '@/modules/ob/SystemAdmin/SystemAdmin.module';
import { Role } from '@/modules/Roles/models/Role.model';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { AccessEndedService } from './AccessEnded.service';
import { CompanyMembersService } from './CompanyMembers.service';
import { PeopleLocksService } from './PeopleLocks.service';
import { SystemPeopleController } from './SystemPeople.controller';
import { SystemPeopleService } from './SystemPeople.service';
import { SystemPeopleWritesService } from './SystemPeopleWrites.service';

/**
 * Evenbooks system admin: people across companies. Its routes are under
 * `ob/system`, so SystemAdminMiddleware covers them.
 */
@Module({
  imports: [
    ClsModule,
    ObMemberAccessModule,
    ObSystemAdminModule,
    RegisterTenancyModel(Role),
  ],
  controllers: [SystemPeopleController],
  providers: [
    InjectSystemModel(ApiKeyModel),
    AccessEndedService,
    CompanyMembersService,
    PeopleLocksService,
    SystemPeopleService,
    SystemPeopleWritesService,
  ],
})
export class ObSystemPeopleModule {}
