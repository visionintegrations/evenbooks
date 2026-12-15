/**
 * Evenbooks: guard for editing the company profile (`PUT /organization`).
 *
 * Once the company is set up, the member needs the route's permission
 * (`Preferences` Mutate), checked by the usual AuthorizationGuard and
 * PermissionGuard. While the company is still being set up the tenant
 * database has no users yet; its only member is the user who created it, so
 * the request goes through as before. The company row is created at sign-up,
 * so a request for a company that does not exist is refused.
 */
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';

@Injectable()
export class CompanySettingsEditGuard implements CanActivate {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly clsService: ClsService,
    private readonly reflector: Reflector,

    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const tenant = await this.tenancyContext.getTenant();
    if (!tenant) {
      throw new ForbiddenException('The company was not found.');
    }
    if (!tenant.seededAt) return true;

    await new AuthorizationGuard(
      this.clsService,
      this.tenantUserModel,
    ).canActivate(context);
    return new PermissionGuard(this.reflector).canActivate(context);
  }
}
