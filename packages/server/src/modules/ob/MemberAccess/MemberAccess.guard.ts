import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { IS_PUBLIC_ROUTE } from '@/modules/Auth/Auth.constants';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { IS_TENANT_AGNOSTIC } from '@/modules/Tenancy/TenancyGlobal.guard';
import { MemberAccessService } from './MemberAccess.service';

/**
 * Refuses a member whom the selected company deactivated, on every request and
 * whatever abilities are cached. An API key belongs to one company, so it is
 * refused on every route that takes it; a session still works outside it.
 */
@Injectable()
export class MemberAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService,
    private readonly memberAccess: MemberAccessService,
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

    const organizationId = this.cls.get<string>('organizationId');
    const userId = this.cls.get<number>('userId');
    if (organizationId && userId) {
      await this.memberAccess.assertActive(userId, organizationId);
    }
    return true;
  }
}
