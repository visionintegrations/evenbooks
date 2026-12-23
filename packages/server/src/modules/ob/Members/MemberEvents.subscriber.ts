import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { events } from '@/common/events/events';
import { Role } from '@/modules/Roles/models/Role.model';
import {
  IRoleCreatedPayload,
  IRoleDeletedPayload,
  IRoleEditedPayload,
} from '@/modules/Roles/Roles.types';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import {
  ITenantUserActivatedPayload,
  ITenantUserDeletedPayload,
  ITenantUserEditedPayload,
  ITenantUserInactivatedPayload,
  IUserInvitedEventPayload,
  IUserInviteResendEventPayload,
} from '@/modules/UsersModule/Users.types';
import {
  AuthEventsService,
  RecordAuthEventInput,
} from '../Security/AuthEvents.service';
import type { ObAuthEventType } from '../Security/Security.constants';

type Detail = RecordAuthEventInput['detail'];

/**
 * Evenbooks M8 P5a: security events for user and role changes, written to
 * `ob_auth_events` from the engine's own events (no upstream service change).
 *
 * Every event carries the acting admin's company (m8-security-mfa.md §2.4),
 * so it is listed only for that company, and its detail holds only ids and
 * role names: never an email, a person's name, a password or a token.
 */
@Injectable()
export class ObMemberEventsSubscriber {
  private readonly logger = new Logger(ObMemberEventsSubscriber.name);

  constructor(
    private readonly authEvents: AuthEventsService,
    private readonly cls: ClsService,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(Role.name)
    private readonly roleModel: TenantModelProxy<typeof Role>,
  ) {}

  @OnEvent(events.inviteUser.sendInvite)
  async onInvited({ user }: IUserInvitedEventPayload) {
    await this.write('user_invited', user?.systemUserId, async () => ({
      tenant_user_id: Number(user.id),
      role: await this.roleSlug(user.roleId),
    }));
  }

  @OnEvent(events.inviteUser.resendInvite)
  async onInviteResent({ user }: IUserInviteResendEventPayload) {
    await this.write('user_invite_resent', user?.systemUserId, async () => ({
      tenant_user_id: Number(user.id),
    }));
  }

  @OnEvent(events.tenantUser.onEdited)
  async onEdited({
    editUserDTO,
    tenantUser,
    oldTenantUser,
    userId,
  }: ITenantUserEditedPayload) {
    if (
      !oldTenantUser ||
      !tenantUser ||
      Number(oldTenantUser.roleId) === Number(tenantUser.roleId) ||
      // Somebody else changed the role while this edit kept it.
      Number(oldTenantUser.roleId) === Number(editUserDTO.roleId)
    ) {
      return;
    }
    await this.write(
      'user_role_changed',
      oldTenantUser.systemUserId,
      async () => ({
        tenant_user_id: Number(userId),
        from: await this.roleSlug(oldTenantUser.roleId),
        to: await this.roleSlug(tenantUser.roleId),
      }),
    );
  }

  /** Not `onDeleted`, which comes again when a deletion is repeated. */
  @OnEvent(events.tenantUser.onRemoved)
  async onRemoved({ tenantUser, userId }: ITenantUserDeletedPayload) {
    if (!tenantUser) return;
    if (!tenantUser.inviteAcceptedAt) {
      await this.write('user_invite_cancelled', null, async () => ({
        tenant_user_id: Number(userId),
      }));
      return;
    }
    await this.write('user_deleted', tenantUser.systemUserId, async () => ({
      tenant_user_id: Number(userId),
      role: await this.roleSlug(tenantUser.roleId),
    }));
  }

  @OnEvent(events.tenantUser.onInactivated)
  async onInactivated({ tenantUser, userId }: ITenantUserInactivatedPayload) {
    await this.write(
      'user_deactivated',
      tenantUser?.systemUserId,
      async () => ({ tenant_user_id: Number(userId) }),
    );
  }

  @OnEvent(events.tenantUser.onActivated)
  async onActivated({ tenantUser, userId }: ITenantUserActivatedPayload) {
    await this.write('user_activated', tenantUser?.systemUserId, async () => ({
      tenant_user_id: Number(userId),
    }));
  }

  @OnEvent(events.roles.onCreated)
  async onRoleCreated({ role }: IRoleCreatedPayload) {
    await this.write('role_created', null, async () => ({
      role_id: Number(role.id),
      name: role.name,
    }));
  }

  @OnEvent(events.roles.onEdited)
  async onRoleEdited({ role, oldRole }: IRoleEditedPayload) {
    await this.write('role_edited', null, async () => ({
      role_id: Number(oldRole?.id ?? role?.id),
      name: role?.name ?? oldRole?.name,
    }));
  }

  @OnEvent(events.roles.onDeleted)
  async onRoleDeleted({ oldRole, roleId }: IRoleDeletedPayload) {
    await this.write('role_deleted', null, async () => ({
      role_id: Number(roleId ?? oldRole?.id),
      name: oldRole?.name,
    }));
  }

  /** Writes one event; a failure is logged and never fails the change. */
  private async write(
    event: ObAuthEventType,
    targetUserId: number | null | undefined,
    detail: () => Promise<Detail>,
  ): Promise<void> {
    try {
      await this.authEvents.record({
        event,
        userId: targetUserId ? Number(targetUserId) : null,
        actorUserId: this.actorUserId(),
        tenantId: await this.tenantId(),
        detail: await detail(),
      });
    } catch (error) {
      this.logger.error(`Cannot record ${event}: ${error?.message}`);
    }
  }

  private actorUserId(): number | null {
    const userId = this.cls.get('userId');
    return userId ? Number(userId) : null;
  }

  /** The acting admin's company: the one the request was made in. */
  private async tenantId(): Promise<number | null> {
    const organizationId = this.cls.get<string>('organizationId');
    if (!organizationId) {
      // Stored with tenant_id null, so no company's admins can list it.
      this.logger.warn(
        'Member event without an organization id: stored with no company, so admins cannot see it.',
      );
      return null;
    }
    const tenant = await this.tenantModel.query().findOne({ organizationId });
    if (!tenant) {
      this.logger.warn(
        `Member event for unknown organization ${organizationId}: stored with no company.`,
      );
      return null;
    }
    return Number(tenant.id);
  }

  private async roleSlug(roleId: number | null | undefined) {
    if (!roleId) return null;
    const role = await this.roleModel().query().findById(roleId);
    return role?.slug ?? null;
  }
}
