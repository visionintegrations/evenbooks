import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { ObVoidModule } from '../Void/Void.module';
import { CustomFieldDocumentGate } from './CustomFieldDocumentGate';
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
    SettingsModule,
    ObVoidModule,
    RegisterTenancyModel(ObCustomField),
    RegisterTenancyModel(ObCustomFieldTarget),
    RegisterTenancyModel(ObCustomFieldValue),
  ],
  controllers: [CustomFieldsController, CustomFieldValuesController],
  providers: [
    CustomFieldsService,
    CustomFieldValuesSubscriber,
    CustomFieldDocumentGate,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
  exports: [CustomFieldsService],
})
export class ObCustomFieldsModule {}
