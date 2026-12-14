import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { FinancialSheetCommonModule } from '@/modules/FinancialStatements/common/FinancialSheetCommon.module';
import { ObReportsModule } from '../Reports/ObReports.module';
import { ObTimeActivity } from '../Time/models/ObTimeActivity.model';
import { ObProject } from './models/ObProject.model';
import { ObEmployee } from './models/ObEmployee.model';
import { ObCostRate } from './models/ObCostRate.model';
import { ProjectsService } from './Projects.service';
import { EmployeesService } from './Employees.service';
import { ProjectReportsService } from './ProjectReports.service';
import { ProjectTagsSubscriber } from './ProjectTags.subscriber';
import { ProjectUsageSubscriber } from './ProjectUsage.subscriber';
import {
  ObEmployeesController,
  ObProjectReportsController,
  ObProjectsController,
} from './Projects.controller';

const models = [
  RegisterTenancyModel(ObProject),
  RegisterTenancyModel(ObEmployee),
  RegisterTenancyModel(ObCostRate),
  RegisterTenancyModel(ObTimeActivity),
];

/**
 * Evenbooks M7.2: projects, employees, labor cost rates and project reports.
 * See docs/evenbooks/design/m7-projects-time.md.
 */
@Module({
  imports: [
    TenancyModule,
    FinancialSheetCommonModule,
    ObReportsModule,
    ...models,
  ],
  controllers: [
    ObProjectsController,
    ObEmployeesController,
    ObProjectReportsController,
  ],
  providers: [
    ProjectsService,
    EmployeesService,
    ProjectReportsService,
    ProjectTagsSubscriber,
    ProjectUsageSubscriber,
  ],
  exports: [...models, ProjectsService, EmployeesService],
})
export class ObProjectsModule {}
