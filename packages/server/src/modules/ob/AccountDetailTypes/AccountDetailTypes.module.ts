import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { TenancyDatabaseModule } from '@/modules/Tenancy/TenancyDB/TenancyDB.module';
import { AccountDetailTypesController } from './AccountDetailTypes.controller';
import { AccountDetailTypesService } from './AccountDetailTypes.service';
import { AccountDetailTypesSubscriber } from './AccountDetailTypes.subscriber';

/** Evenbooks A3: QuickBooks-style account detail types. */
@Module({
  imports: [TenancyModule, TenancyDatabaseModule],
  controllers: [AccountDetailTypesController],
  providers: [AccountDetailTypesService, AccountDetailTypesSubscriber],
})
export class AccountDetailTypesModule {}
