import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { ObMemberAccessModule } from '@/modules/ob/MemberAccess/MemberAccess.module';
import { ObSystemAdminModule } from '@/modules/ob/SystemAdmin/SystemAdmin.module';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';
import { ObSecurityModule } from '@/modules/ob/Security/Security.module';
import { Role } from '@/modules/Roles/models/Role.model';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { AccessEndedService } from './AccessEnded.service';
import { CompanyUserWritesService } from './CompanyUserWrites.service';
import { PeopleLocksService } from './PeopleLocks.service';
import { SystemMembershipsService } from './SystemMemberships.service';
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
    ObSecurityModule,
    ObSystemAdminModule,
    RegisterTenancyModel(Role),
  ],
  controllers: [SystemPeopleController],
  providers: [
    InjectSystemModel(ApiKeyModel),
    InjectSystemModel(UserInvite),
    AccessEndedService,
    CompanyUserWritesService,
    InviteAccountsService,
    PeopleLocksService,
    SystemMembershipsService,
    SystemPeopleService,
    SystemPeopleWritesService,
  ],
})
export class ObSystemPeopleModule {}
