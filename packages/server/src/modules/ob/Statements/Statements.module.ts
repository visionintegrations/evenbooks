import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ChromiumlyTenancyModule } from '@/modules/ChromiumlyTenancy/ChromiumlyTenancy.module';
import { ObStatement } from './models/ObStatement.model';
import { StatementsService } from './Statements.service';
import { StatementsPdfService } from './StatementsPdf.service';
import { ObStatementsController } from './Statements.controller';

const models = [RegisterTenancyModel(ObStatement)];

/**
 * Evenbooks B3: customer statements (balance forward, open item, transaction).
 * See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
@Module({
  imports: [TenancyModule, ChromiumlyTenancyModule, ...models],
  controllers: [ObStatementsController],
  providers: [StatementsService, StatementsPdfService],
  exports: [StatementsService, StatementsPdfService],
})
export class ObStatementsModule {}
