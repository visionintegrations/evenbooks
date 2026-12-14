import { Module } from '@nestjs/common';
import { AuthModule } from '@/modules/Auth/Auth.module';
import { ObSecurityModule } from '../Security/Security.module';
import { ChangePasswordService } from './ChangePassword.service';
import { ObChangePasswordController } from './ChangePassword.controller';
import { ObMemberEventsSubscriber } from './MemberEvents.subscriber';
import { MemberManagementGuard } from './MemberManagement.guard';
import { OwnerFlagInterceptor } from './OwnerFlag.interceptor';

/**
 * Evenbooks M8 P5a: member management guards, owner flag, change password and
 * member/role security events. The guard and the interceptor are applied by
 * decorators on the upstream users, invite and roles controllers.
 * See docs/evenbooks/design/m8-p5-users-profile.md.
 */
@Module({
  imports: [AuthModule, ObSecurityModule],
  controllers: [ObChangePasswordController],
  providers: [
    ChangePasswordService,
    ObMemberEventsSubscriber,
    MemberManagementGuard,
    OwnerFlagInterceptor,
  ],
  exports: [MemberManagementGuard, OwnerFlagInterceptor],
})
export class ObMembersModule {}
