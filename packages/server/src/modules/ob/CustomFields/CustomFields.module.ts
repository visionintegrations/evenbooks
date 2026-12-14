import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ObCustomField } from './models/ObCustomField.model';
import { ObCustomFieldTarget } from './models/ObCustomFieldTarget.model';
import { ObCustomFieldValue } from './models/ObCustomFieldValue.model';
import { CustomFieldsService } from './CustomFields.service';
import { CustomFieldValuesSubscriber } from './CustomFieldValues.subscriber';
import {
  CustomFieldValuesController,
  CustomFieldsController,
} from './CustomFields.controller';

/**
 * Evenbooks M7.4a: custom fields on customers, vendors, products and sales/purchase forms.
 * Non-posting. See docs/evenbooks/design/m7-custom-fields.md.
 */
@Module({
  imports: [
    TenancyModule,
    RegisterTenancyModel(ObCustomField),
    RegisterTenancyModel(ObCustomFieldTarget),
    RegisterTenancyModel(ObCustomFieldValue),
  ],
  controllers: [CustomFieldsController, CustomFieldValuesController],
  providers: [CustomFieldsService, CustomFieldValuesSubscriber],
  exports: [CustomFieldsService],
})
export class ObCustomFieldsModule {}
