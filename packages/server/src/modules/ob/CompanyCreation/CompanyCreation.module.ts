import { Module } from '@nestjs/common';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { CompanyCreationService } from './CompanyCreation.service';
import { ObSystemSetting } from './models/ObSystemSetting.model';

@Module({
  providers: [InjectSystemModel(ObSystemSetting), CompanyCreationService],
  exports: [CompanyCreationService],
})
export class ObCompanyCreationModule {}
