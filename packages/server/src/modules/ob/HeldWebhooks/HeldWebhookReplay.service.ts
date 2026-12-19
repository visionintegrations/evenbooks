import { Inject, Injectable, Logger } from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import {
  errorCode,
  HeldWebhooksService,
} from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { HeldWebhookApplyService } from './HeldWebhookApply.service';

/**
 * Applies the held events of a company, each payment in order. An event is
 * deleted only after it is applied, so a run that stops is continued by the
 * next one, and an event applied just before the stop is recognized as a
 * duplicate. Two runs at once are safe for the same reason: neither goes on to
 * the next event of a payment before this one is applied.
 */
@Injectable()
export class HeldWebhookReplayService {
  private readonly logger = new Logger(HeldWebhookReplayService.name);

  constructor(
    private readonly held: HeldWebhooksService,
    private readonly suspensions: TenantSuspensionService,
    private readonly applier: HeldWebhookApplyService,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  async replay(tenantId: number): Promise<void> {
    const tenant = await this.tenantModel.query().findById(tenantId);
    if (!tenant) return;
    for (const orderKey of await this.held.findOrderKeys(tenantId)) {
      if (!(await this.replayInOrder(tenant, orderKey))) return;
    }
  }

  /** Returns false when the company is suspended again. */
  private async replayInOrder(
    tenant: TenantModel,
    orderKey: string,
  ): Promise<boolean> {
    for (;;) {
      if (await this.suspensions.find(tenant.id)) return false;
      const next = await this.held.findNext(tenant.id, orderKey);
      if (!next) return true;
      const dueAt = next.nextAttemptAt && new Date(next.nextAttemptAt);
      if (dueAt && dueAt.getTime() > Date.now()) return true;
      try {
        await this.applier.apply(tenant, next);
      } catch (error) {
        this.logger.error(
          `Could not apply held ${next.source} event ${next.eventId}: ${errorCode(error)}; kept, and tried again later`,
        );
        await this.held.recordFailure(next, error);
        return true;
      }
      await this.held.remove(next.id);
    }
  }
}
