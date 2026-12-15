/**
 * Evenbooks M8 (create another company): the rules around the engine's
 * `/workspaces` routes. Workspace routes require a signed-in session, and
 * adding a company is limited per user. See
 * docs/evenbooks/design/m8-create-company.md.
 */
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { OrganizationBuildQueue } from '@/modules/Organization/Organization.types';
import { SignedInSessionOnlyGuard } from './SignedInSessionOnly.guard';
import { CompanyCreationPolicyInterceptor } from './CompanyCreationPolicy.interceptor';

@Module({
  imports: [BullModule.registerQueue({ name: OrganizationBuildQueue })],
  providers: [
    { provide: APP_GUARD, useClass: SignedInSessionOnlyGuard },
    { provide: APP_INTERCEPTOR, useClass: CompanyCreationPolicyInterceptor },
  ],
})
export class ObCompaniesModule {}
