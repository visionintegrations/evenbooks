import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { MailModule } from '@/modules/Mail/Mail.module';
import { ObStatementsModule } from '@/modules/ob/Statements/Statements.module';
import { ObSentMail } from './models/ObSentMail.model';
import { SalesMailService } from './SalesMail.service';
import { StatementMailService } from './StatementMail.service';
import { SentMailSubscriber } from './SentMail.subscriber';
import { ObSalesMailController } from './SalesMail.controller';

const models = [RegisterTenancyModel(ObSentMail)];

/**
 * Evenbooks M8 P3: send and print. Sent-mail log, SMTP status, statement email.
 * See docs/evenbooks/design/m8-p3-send-print.md.
 */
@Module({
  imports: [TenancyModule, MailModule, ObStatementsModule, ...models],
  controllers: [ObSalesMailController],
  providers: [SalesMailService, StatementMailService, SentMailSubscriber],
  exports: [SalesMailService],
})
export class ObSalesMailModule {}
