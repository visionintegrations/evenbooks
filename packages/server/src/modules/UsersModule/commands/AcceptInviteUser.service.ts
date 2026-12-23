import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import {
  IAcceptInviteEventPayload,
  ICheckInviteEventPayload,
} from '../Users.types';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { events } from '@/common/events/events';
import { hashPassword } from '@/modules/Auth/Auth.utils';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';
import { UserInvite } from '../models/InviteUser.model';
import { ModelObject } from 'objection';
import { InviteUserDto } from '../dtos/InviteUser.dto';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { emailProven } from '@/modules/ob/Security/emailProof';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';

interface InviteAcceptResponseDto {
  inviteToken: { email: string; token: string; createdAt: Date };
  orgName: string;
  /** The email has an account: its owner signs in and joins with it. */
  requiresSignin: boolean;
}

interface AcceptedInvite {
  systemUser: SystemUser;
  tenant: TenantModel;
  inviteToken: ModelObject<UserInvite>;
}

@Injectable()
export class AcceptInviteUserService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(UserInvite.name)
    private readonly userInviteModel: typeof UserInvite,

    private readonly eventEmitter: EventEmitter2,
    private readonly cls: ClsService,
    private readonly suspensions: TenantSuspensionService,
    private readonly inviteAccounts: InviteAccountsService,
  ) {}

  /**
   * Accept the received invite.
   * @param {string} token
   * @param {IInviteUserInput} inviteUserInput
   * @throws {ServiceErrors}
   * @returns {Promise<void>}
   */
  public async acceptInvite(
    token: string,
    inviteUserDTO: InviteUserDto,
  ): Promise<void> {
    // Evenbooks M8c: refuse an unknown or expired token before the costly
    // password hash. The transaction below checks it again under a lock.
    await this.getInviteTokenOrThrowError(token);

    // Hash the given password.
    const hashedPassword = await hashPassword(inviteUserDTO.password);

    // Accept the invite under a single system-database transaction.
    await this.inviteAccounts.transaction(async (trx) => {
      // Retrieve the invite token or throw not found error.
      const inviteToken = await this.lockInvite(token, trx);

      // Evenbooks: a link must never change an account that is in use. Its
      // owner signs in and joins instead.
      if (await this.inviteAccounts.findLogin(inviteToken, trx)) {
        throw new ServiceError(
          ERRORS.INVITE_SIGNIN_REQUIRED,
          'This email already has an account. Sign in to accept the invitation.',
        );
      }
      // Sets the invited user details after invite accepting.
      const systemUser = await this.systemUserModel
        .query(trx)
        .updateAndFetchById(inviteToken.userId, {
          firstName: inviteUserDTO.firstName,
          lastName: inviteUserDTO.lastName,
          email: inviteToken.email,
          // The row may come from another company's earlier invitation.
          tenantId: inviteToken.tenantId,
          inviteAcceptedAt: moment().format('YYYY-MM-DD'),
          password: hashedPassword,
          // The invitation was mailed to this email.
          ...emailProven(),
        });

      if (!systemUser) {
        throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
      }
      await this.addMember(inviteToken, systemUser, trx, inviteUserDTO);
    });
  }

  /**
   * Evenbooks: accepts the invite as the signed-in user, who must be the one
   * it was sent to. Nothing on the account itself changes.
   * @param {string} token
   * @param {number} userId - The signed-in system user.
   * @returns The company they joined.
   */
  public async joinInvite(
    token: string,
    userId: number,
  ): Promise<{ organizationId: string }> {
    return this.inviteAccounts.transaction(async (trx) => {
      const inviteToken = await this.lockInvite(token, trx);
      const login = await this.inviteAccounts.findLogin(inviteToken, trx);

      if (!login || Number(login.id) !== Number(userId)) {
        throw new ServiceError(
          ERRORS.INVITE_OTHER_ACCOUNT,
          'This invitation was sent to another account.',
          null,
          HttpStatus.FORBIDDEN,
        );
      }
      // The session was checked before the lock: it may be closed since.
      if (!login.active) {
        throw new ServiceError(
          ERRORS.INVITE_ACCOUNT_INACTIVE,
          'This account is inactive.',
          null,
          HttpStatus.FORBIDDEN,
        );
      }
      const membership = await this.userTenantModel
        .query(trx)
        .findOne({ userId: login.id, tenantId: inviteToken.tenantId });
      if (membership) {
        throw new ServiceError(
          ERRORS.INVITE_ALREADY_MEMBER,
          'You already belong to this company.',
        );
      }
      const tenant = await this.addMember(inviteToken, login, trx);
      return { organizationId: tenant.organizationId };
    });
  }

  /**
   * Evenbooks: reads the invite under the locks that a cancellation takes too,
   * so one of the two sees what the other did.
   */
  private async lockInvite(
    token: string,
    trx: Knex.Transaction,
  ): Promise<ModelObject<UserInvite>> {
    const lock = ({ email, userId }: ModelObject<UserInvite>) =>
      this.inviteAccounts.lockAccounts(email, [userId], trx);

    const seen = await this.getInviteTokenOrThrowError(token, trx);
    await lock(seen);
    const invite = await this.getInviteTokenOrThrowError(token, trx);
    // It leads to a new account if the old one was deleted meanwhile.
    if (invite.userId !== seen.userId) await lock(invite);
    return invite;
  }

  /**
   * Uses up the company's invites of this person and makes them a member. The
   * company's own users table comes last: if it no longer has the person, or
   * can't be changed, nothing of this is saved.
   */
  private async addMember(
    inviteToken: ModelObject<UserInvite>,
    systemUser: SystemUser,
    trx: Knex.Transaction,
    inviteUserDTO?: InviteUserDto,
  ): Promise<TenantModel> {
    const tenant = await this.tenantModel
      .query(trx)
      .findById(inviteToken.tenantId);

    if (!tenant) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    const used = await this.inviteAccounts.deleteInvites(
      inviteToken.tenantId,
      { email: inviteToken.email, systemUserId: inviteToken.userId },
      trx,
    );
    if (!used) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Link the invited user to the tenant as a member so they can sign in.
    await this.userTenantModel.query(trx).insert({
      userId: systemUser.id,
      tenantId: inviteToken.tenantId,
      role: 'member',
    });
    await this.syncAcceptedInvite(
      { systemUser, tenant, inviteToken },
      inviteUserDTO,
    );
    return tenant;
  }

  /** Updates the company's own users table, in that company's context. */
  private async syncAcceptedInvite(
    { systemUser, tenant, inviteToken }: AcceptedInvite,
    inviteUserDTO?: InviteUserDto,
  ): Promise<void> {
    // Set CLS values for tenant context before triggering sync events.
    this.cls.set('userId', systemUser.id);
    this.cls.set('organizationId', tenant.organizationId);

    // Triggers `onUserAcceptInvite` event.
    await this.eventEmitter.emitAsync(events.inviteUser.acceptInvite, {
      inviteToken,
      user: systemUser,
      inviteUserDTO,
    } as IAcceptInviteEventPayload);
  }

  /**
   * Validate the given invite token.
   * @param {string} token - the given token string.
   * @throws {ServiceError}
   */
  public async checkInvite(token: string): Promise<InviteAcceptResponseDto> {
    const inviteToken = await this.getInviteTokenOrThrowError(token);

    // Find the tenant that associated to the given token.
    const tenant = await this.tenantModel
      .query()
      .findById(inviteToken.tenantId)
      .withGraphFetched('metadata');

    if (!tenant) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Triggers `onUserCheckInvite` event.
    await this.eventEmitter.emitAsync(events.inviteUser.checkInvite, {
      inviteToken,
      tenant,
    } as ICheckInviteEventPayload);

    // Explicitly convert to plain object to ensure all fields are serialized
    const result = {
      inviteToken: {
        email: inviteToken.email,
        token: inviteToken.token,
        createdAt: inviteToken.createdAt,
      },
      orgName: tenant.metadata.name,
      requiresSignin: !!(await this.inviteAccounts.findLogin(inviteToken)),
    };
    return result;
  }

  /**
   * Retrieve invite model from the given token or throw error.
   * @param {string} token - Then given token string.
   * @throws {ServiceError}
   * @returns {Invite}
   */
  private getInviteTokenOrThrowError = async (
    token: string,
    trx?: Knex.Transaction,
  ): Promise<ModelObject<UserInvite>> => {
    const inviteToken = await this.userInviteModel
      .query(trx)
      .modify('notExpired')
      .findOne('token', token);

    if (!inviteToken) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    // Evenbooks: nobody joins a suspended company. The invite stays valid.
    await this.suspensions.assertTenantNotSuspended(inviteToken.tenantId);
    return inviteToken;
  };

  /**
   * Validate the given user email and phone number uniquine.
   * @param {IInviteUserInput} inviteUserInput
   */
  private validateUserPhoneNumberNotExists = async (
    phoneNumber: string,
  ): Promise<void> => {
    const foundUser = await SystemUser.query().findOne({ phoneNumber });

    if (foundUser) {
      throw new ServiceError(ERRORS.PHONE_NUMBER_EXISTS);
    }
  };
}
