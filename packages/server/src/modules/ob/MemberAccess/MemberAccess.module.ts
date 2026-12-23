import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { MemberAccessService } from './MemberAccess.service';
import { UsableCompanyService } from './UsableCompany.service';

@Module({
  imports: [ClsModule],
  providers: [MemberAccessService, UsableCompanyService],
  exports: [MemberAccessService, UsableCompanyService],
})
export class ObMemberAccessModule {}
