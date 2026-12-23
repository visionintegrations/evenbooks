import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { CompanyMembersService } from '@/modules/ob/SystemPeople/CompanyMembers.service';
import { Role } from '@/modules/Roles/models/Role.model';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { AdminLockService } from './AdminLock.service';
import { MemberAccessService } from './MemberAccess.service';
import { UsableCompanyService } from './UsableCompany.service';

@Module({
  imports: [ClsModule, RegisterTenancyModel(Role)],
  providers: [
    AdminLockService,
    CompanyMembersService,
    MemberAccessService,
    UsableCompanyService,
  ],
  exports: [
    AdminLockService,
    CompanyMembersService,
    MemberAccessService,
    UsableCompanyService,
  ],
})
export class ObMemberAccessModule {}
