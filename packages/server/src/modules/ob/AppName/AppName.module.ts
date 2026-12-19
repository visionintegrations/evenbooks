import { Global, Module } from '@nestjs/common';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { ObSystemSetting } from '@/modules/ob/CompanyCreation/models/ObSystemSetting.model';
import { AppNameService } from './AppName.service';

/** Evenbooks: the display name of the program. Global, so mail and sign-in can use it. */
@Global()
@Module({
  providers: [InjectSystemModel(ObSystemSetting), AppNameService],
  exports: [AppNameService],
})
export class ObAppNameModule {}
