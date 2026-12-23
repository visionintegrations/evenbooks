import * as bcrypt from 'bcrypt';
import { BaseModel } from '@/models/Model';

export class SystemUser extends BaseModel {
  public readonly firstName: string;
  public readonly lastName: string;
  public readonly email: string;
  public password: string;
  public googleId?: string;

  public readonly active: boolean;
  public readonly tenantId: number;
  public readonly defaultTenantId?: number;
  public readonly verifyToken: string;
  public readonly verified: boolean;
  public readonly inviteAcceptedAt!: string;
  /** Evenbooks M8a: session tokens issued before this time are refused. */
  public tokensValidAfter?: Date | null;
  /** Evenbooks: when the owner last proved that they read this email. */
  public emailProvenAt?: Date | null;
  /** Evenbooks: when the system admin closed the login; only they open it. */
  public deactivatedByOperatorAt?: Date | null;

  static get tableName() {
    return 'users';
  }

  /**
   * Model modifiers.
   */
  static get modifiers() {
    return {
      /**
       * Filters the invite accepted users.
       */
      inviteAccepted(query) {
        query.whereNotNull('invite_accepted_at');
      },

      active(query) {
        query.where('active', true);
      },
    };
  }

  async hashPassword(): Promise<void> {
    const salt = await bcrypt.genSalt();
    if (!/^\$2[abxy]?\$\d+\$/.test(this.password)) {
      this.password = await bcrypt.hash(this.password, salt);
    }
  }

  async checkPassword(plainPassword: string): Promise<boolean> {
    return await bcrypt.compare(plainPassword, this.password);
  }
}
