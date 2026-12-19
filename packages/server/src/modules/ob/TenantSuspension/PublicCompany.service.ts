import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { TenantSuspensionService } from './TenantSuspension.service';

/**
 * The one way a public request (a share link, a payment reference) gets into
 * a company's books. `TenantSuspensionGuard` can't check these: the company is
 * only known once the link is looked up. Nothing of the company may be read or
 * written before `enter` returns.
 */
@Injectable()
export class PublicCompanyService {
  constructor(
    private readonly cls: ClsService,
    private readonly suspensions: TenantSuspensionService,
  ) {}

  /**
   * Switches the request to the company of a link. A company that is missing
   * or suspended gets the caller's own "not found" answer, so a visitor can't
   * tell which it is. When that can't be read, the request is refused (503).
   */
  async enter(
    tenant: { id: number; organizationId: string } | null | undefined,
    notFound: () => Error,
  ): Promise<void> {
    if (!tenant) throw notFound();
    const suspended = await this.suspensions.findSuspendedIds([tenant.id]);
    if (suspended.size) throw notFound();
    this.cls.set('organizationId', tenant.organizationId);
  }
}
