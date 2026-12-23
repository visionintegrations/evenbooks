import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { ActingUserService } from './ActingUser.service';

@Module({
  imports: [ClsModule],
  providers: [ActingUserService],
  exports: [ActingUserService],
})
export class ObActingUserModule {}
