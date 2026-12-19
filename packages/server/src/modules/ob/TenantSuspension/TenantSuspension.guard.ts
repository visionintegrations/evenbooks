import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { IS_PUBLIC_ROUTE } from '@/modules/Auth/Auth.constants';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { IS_TENANT_AGNOSTIC } from '@/modules/Tenancy/TenancyGlobal.guard';
import { TenantSuspensionService } from './TenantSuspension.service';

/**
 * Refuses requests for a suspended company. Registered right after
 * `TenancyGlobalGuard`, so only members learn that it is suspended. An API
 * key belongs to one company, so it is refused on every route that takes it;
 * a session still works on routes outside any company.
 */
@Injectable()
export class TenantSuspensionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService,
    private readonly suspensions: TenantSuspensionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const targets = [context.getHandler(), context.getClass()];
    const has = (key: string) =>
      !!this.reflector.getAllAndOverride<boolean>(key, targets);
    if (has(IS_PUBLIC_ROUTE)) return true;

    const { headers } = context.switchToHttp().getRequest();
    const isApiKey = !!getAuthApiKey(headers?.authorization?.trim() || '');
    if (has(IS_TENANT_AGNOSTIC) && !isApiKey) return true;

    // From the key's own company for an API key, else from the header.
    const organizationId = this.cls.get<string>('organizationId');
    if (organizationId) {
      await this.suspensions.assertOrganizationNotSuspended(organizationId);
    }
    return true;
  }
}
