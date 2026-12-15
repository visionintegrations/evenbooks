import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthThrottle } from '@/modules/App/AppThrottle.throttlers';
import { ClsService } from 'nestjs-cls';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { RejectApiKeyGuard } from '@/modules/Auth/two-factor/RejectApiKey.guard';
import { AllowWithoutTwoFactor } from '@/modules/Auth/two-factor/TwoFactor.constants';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { AdminTwoFactorResetService } from './AdminTwoFactorReset.service';
import { SecurityQueriesService } from './SecurityQueries.service';
import { AuthEventsService } from './AuthEvents.service';
import {
  AdminTwoFactorResetDto,
  AuthEventsQueryDto,
} from './dtos/Security.dto';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { revokeUserTokens } from './tokenRevocation';
import { revokeUserApiKeys } from './apiKeyAccess';

/**
 * Evenbooks M8a: administrator view of the members' two-step verification and
 * sign-in events, and the admin reset. See docs/evenbooks/design/m8-security-mfa.md.
 */
@Controller('ob')
@ApiTags('Evenbooks security')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard, RejectApiKeyGuard)
export class ObSecurityAdminController {
  constructor(
    private readonly resetService: AdminTwoFactorResetService,
    private readonly queries: SecurityQueriesService,
    private readonly tenancyContext: TenancyContext,
    private readonly cls: ClsService,
  ) {}

  @Post('users/:id/two-factor/reset')
  @HttpCode(200)
  @AuthThrottle()
  @RequirePermission('manage', 'all')
  @ApiOperation({
    summary:
      "Turn off another member's two-step verification (administrators; password re-entry required)",
  })
  async reset(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AdminTwoFactorResetDto,
  ) {
    const tenant = await this.tenancyContext.getTenant();
    return this.resetService.reset({
      actorUserId: this.cls.get<number>('userId'),
      tenantId: tenant.id,
      targetUserId: id,
      password: body.password,
      code: body.code,
      recoveryCode: body.recoveryCode,
    });
  }

  @Get('users/security')
  @RequirePermission('manage', 'all')
  @ApiOperation({
    summary: "The company members' two-step verification status",
  })
  async members() {
    const tenant = await this.tenancyContext.getTenant();
    return { users: await this.queries.listMembers(tenant.id) };
  }

  @Get('security/events')
  @RequirePermission('manage', 'all')
  @ApiOperation({
    summary: 'Sign-in and two-step events of the company members',
  })
  async events(@Query() query: AuthEventsQueryDto) {
    const tenant = await this.tenancyContext.getTenant();
    return this.queries.listEvents(tenant.id, query);
  }
}

/**
 * "Sign out everywhere": ends every session of the signed-in user, this one
 * included.
 */
@Controller('ob/auth/sessions')
@ApiTags('Evenbooks security')
@TenantAgnosticRoute()
@AllowWithoutTwoFactor()
@UseGuards(RejectApiKeyGuard)
export class ObSessionsController {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,
    private readonly authEvents: AuthEventsService,
    private readonly cls: ClsService,
  ) {}

  @Post('revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out of every session, this one included' })
  async revoke() {
    const userId = this.cls.get<number>('userId');
    // Evenbooks M8c: signing out everywhere also revokes the user's API keys.
    await this.systemUserModel.transaction(async (trx) => {
      await revokeUserTokens(this.systemUserModel, userId, trx);
      await revokeUserApiKeys(this.apiKeyModel, userId, trx);
    });
    await this.authEvents.record({
      event: 'sessions_revoked',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
    });
    return { revoked: true };
  }
}
