import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { MemberAccessService } from './MemberAccess.service';

@Module({
  imports: [ClsModule],
  providers: [MemberAccessService],
  exports: [MemberAccessService],
})
export class ObMemberAccessModule {}
