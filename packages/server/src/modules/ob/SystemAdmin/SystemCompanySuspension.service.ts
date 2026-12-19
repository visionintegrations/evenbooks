import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { HeldWebhooksService } from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import {
  TENANT_SUSPENDED_EVENT,
  TenantSuspendedPayload,
  TenantSuspension,
  TenantSuspensionService,
} from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import {
  fitText,
  MAX_REASON_LENGTH,
  SystemAdminActor,
  SystemAdminAuditService,
} from './SystemAdminAudit.service';
import {
  SystemAdminWriteRefused,
  SystemAdminWriteService,
} from './SystemAdminWrite.service';

export interface SystemCompanySuspension {
  id: number;
  suspension: TenantSuspension | null;
}

/** As it was sent: checked here, not by a DTO, so a refusal is recorded. */
export interface SystemCompanySuspensionRequest {
  companyId: string;
  /** The `organization-id` header: the company the admin is signed in to. */
  organizationId: unknown;
  body: unknown;
}

/** The system admin's suspend and reactivate. Both are safe to repeat. */
@Injectable()
export class SystemCompanySuspensionService {
  constructor(
    private readonly config: ConfigService,
    private readonly suspensions: TenantSuspensionService,
    private readonly heldWebhooks: HeldWebhooksService,
    private readonly writes: SystemAdminWriteService,
    private readonly audit: SystemAdminAuditService,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(TenantMetadata.name)
    private readonly metadataModel: typeof TenantMetadata,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async suspend(
    actor: SystemAdminActor,
    request: SystemCompanySuspensionRequest,
  ) {
    const result = await this.change(
      'companies.suspend',
      actor,
      request,
      async (id, trx) => {
        const reason = (request.body as { reason: string }).reason.trim();
        const { deletionCancelled } = await this.suspensions.suspend(
          id,
          { by: actor.userId, reason: fitText(reason, MAX_REASON_LENGTH)! },
          trx,
        );
        if (deletionCancelled) {
          const action = 'companies.cancel_delete';
          await this.audit.recordWrite(
            actor,
            { action, target: String(id), reason },
            trx,
          );
        }
      },
    );
    // After the commit: a dropped dashboard that reconnects is refused.
    const payload: TenantSuspendedPayload = { tenantId: result.id };
    this.eventEmitter.emit(TENANT_SUSPENDED_EVENT, payload);
    return result;
  }

  /** Never depends on the setting, so a suspended company can't get stuck. */
  async reactivate(
    actor: SystemAdminActor,
    request: SystemCompanySuspensionRequest,
  ) {
    const result = await this.change(
      'companies.reactivate',
      actor,
      request,
      async (id, trx) => {
        await this.suspensions.reactivate(id, trx);
        await this.heldWebhooks.retryNow(id, trx);
      },
    );
    // After the commit. If this is lost, the scheduled scan finds the events.
    this.heldWebhooks.announce(result.id);
    return result;
  }

  private change(
    action: 'companies.suspend' | 'companies.reactivate',
    actor: SystemAdminActor,
    { companyId, organizationId, body }: SystemCompanySuspensionRequest,
    apply: (tenantId: number, trx: Knex.Transaction) => Promise<void>,
  ): Promise<SystemCompanySuspension> {
    const { reason, confirm } = (body ?? {}) as Record<string, unknown>;

    return this.writes.run(
      actor,
      { action, target: companyId, reason },
      async (trx) => {
        const isSuspend = action === 'companies.suspend';
        if (isSuspend && !this.isSuspendEnabled()) {
          throw new SystemAdminWriteRefused(
            'SUSPEND_DISABLED',
            'Suspending companies is turned off in the server settings.',
            HttpStatus.CONFLICT,
          );
        }
        // First, before any plain read: the first one fixes what every later
        // plain read in this transaction sees, so it must come after the wait.
        const id = await this.lockCompany(companyId, trx);
        const ownId = await this.findOwnCompanyId(actor, organizationId, trx);
        if (isSuspend && id === ownId) {
          throw new SystemAdminWriteRefused(
            'OWN_COMPANY',
            'You cannot suspend the company you are signed in to.',
            HttpStatus.CONFLICT,
          );
        }
        await this.assertConfirmed(id, confirm, trx);
        await apply(id, trx);
        return { id, suspension: await this.suspensions.find(id, trx) };
      },
    );
  }

  private isSuspendEnabled(): boolean {
    const raw = this.config.get('SYSTEM_ADMIN_SUSPEND_ENABLED');
    return String(raw ?? '').trim() === 'true';
  }

  /** The session holds no company, so the request must name one of the admin's. */
  private async findOwnCompanyId(
    actor: SystemAdminActor,
    organizationId: unknown,
    trx: Knex.Transaction,
  ): Promise<number> {
    const tenant =
      typeof organizationId === 'string' && organizationId
        ? await this.tenantModel
            .query(trx)
            .select('id')
            .findOne({ organizationId })
        : undefined;
    const membership =
      tenant &&
      (await this.userTenantModel
        .query(trx)
        .select('id')
        .findOne({ userId: actor.userId, tenantId: tenant.id }));
    if (!membership) {
      throw new SystemAdminWriteRefused(
        'ORGANIZATION_REQUIRED',
        'Send the organization-id header of the company you are signed in to.',
      );
    }
    return Number(tenant!.id);
  }

  /** Locks the company's row, so two changes to it run one after the other. */
  private async lockCompany(
    companyId: string,
    trx: Knex.Transaction,
  ): Promise<number> {
    const id = /^[1-9]\d{0,14}$/.test(companyId) ? Number(companyId) : null;
    const tenant =
      id !== null &&
      (await this.tenantModel.query(trx).select('id').findById(id).forUpdate());
    if (!tenant) {
      throw new SystemAdminWriteRefused(
        'COMPANY_NOT_FOUND',
        'There is no company with this id.',
        HttpStatus.NOT_FOUND,
      );
    }
    return Number(tenant.id);
  }

  /** A company that is not set up yet has no name: its id is typed instead. */
  private async assertConfirmed(
    id: number,
    confirm: unknown,
    trx: Knex.Transaction,
  ): Promise<void> {
    const metadata = await this.metadataModel
      .query(trx)
      .select('name')
      .findOne({ tenantId: id });
    const expected = metadata?.name?.trim() || String(id);
    if (typeof confirm !== 'string' || confirm.trim() !== expected) {
      throw new SystemAdminWriteRefused(
        'CONFIRMATION_MISMATCH',
        'Type the name of the company exactly as it is shown.',
      );
    }
  }
}
