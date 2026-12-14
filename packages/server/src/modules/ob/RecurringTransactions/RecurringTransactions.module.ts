import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { ObRecurringRun } from './models/ObRecurringRun.model';
import { OB_RECURRING_QUEUE } from './RecurringTransactions.types';
import { RecurringStore } from './RecurringStore.service';
import { RecurringClock } from './RecurringClock.service';
import { RecurringGenerator, TXN_CREATOR } from './RecurringGenerator.service';
import { EngineTxnCreator } from './EngineTxnCreator.service';
import {
  CREATOR_GATE,
  RecurringCreatorGate,
} from './RecurringCreatorGate.service';
import { RecurringTemplatesService } from './RecurringTemplates.service';
import { RecurringRunsSubscriber } from './RecurringRuns.subscriber';
import { RecurringQueue } from './RecurringQueue.service';
import { RecurringScan } from './RecurringScan.service';
import { RecurringTransactionsProcessor } from './RecurringTransactions.processor';
import { ObRecurringTransactionsController } from './RecurringTransactions.controller';

/**
 * Evenbooks B4: recurring templates for every transaction type, generated through the engine's own
 * create commands by a background scheduler. See docs/evenbooks/design/b4-recurring.md.
 */
@Module({
  imports: [
    TenancyModule,
    RegisterTenancyModel(ObRecurringTemplate),
    RegisterTenancyModel(ObRecurringRun),
    BullModule.registerQueue({ name: OB_RECURRING_QUEUE }),
  ],
  controllers: [ObRecurringTransactionsController],
  providers: [
    InjectSystemModel(UserTenant),
    RecurringStore,
    RecurringClock,
    EngineTxnCreator,
    { provide: TXN_CREATOR, useExisting: EngineTxnCreator },
    RecurringCreatorGate,
    { provide: CREATOR_GATE, useExisting: RecurringCreatorGate },
    RecurringGenerator,
    RecurringTemplatesService,
    RecurringRunsSubscriber,
    RecurringQueue,
    RecurringScan,
    RecurringTransactionsProcessor,
  ],
})
export class ObRecurringTransactionsModule {}
