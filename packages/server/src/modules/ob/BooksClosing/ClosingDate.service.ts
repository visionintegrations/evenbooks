/**
 * Evenbooks (A1): QuickBooks-style "Close the books". The closing date is the engine's
 * transactions lock (module `all`); this service adds the warn/password mode, the
 * password hash and the audit trail, and implements the override hook the engine's
 * TransactionsLockingGuard consults.
 */
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService, CLS_REQ } from 'nestjs-cls';
import { Knex } from 'knex';
import * as bcrypt from 'bcrypt';
import * as moment from 'moment';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import {
  TransactionsLockingGroup,
  TransactionsLockingType,
} from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { ClosingDatePasswordLimiter } from './ClosingDatePasswordLimiter';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import {
  ClosingDateConfig,
  ClosingDateMode,
  ClosingDateOverrideHook,
  CLOSING_DATE_PASSWORD_HEADER,
  decideClosingDateOverride,
  isClosingDateLock,
} from './ClosingDateOverride';

export const CLOSING_DATE_TABLE = 'obClosingDate';
export const CLOSING_DATE_AUDIT_SUBJECT = 'ClosingDate';

const MESSAGES = {
  CLOSING_DATE_WARNING:
    'This transaction is dated on or before the closing date. Confirm to save it anyway.',
  CLOSING_DATE_PASSWORD_REQUIRED:
    'This transaction is dated on or before the closing date. Enter the closing date password to save it.',
  CLOSING_DATE_PASSWORD_INVALID: 'The closing date password is incorrect.',
  CLOSING_DATE_OVERRIDE_FORBIDDEN:
    'You do not have permission to change transactions on or before the closing date.',
  CLOSING_DATE_PASSWORD_LOCKED:
    'Too many incorrect closing date passwords. Try again in 15 minutes.',
};

/** Same permission as setting the closing date (Preferences/manage-closing-date). */
export const CLOSING_DATE_OVERRIDE_PERMISSION = {
  action: PreferencesAction.ManageClosingDate as string,
  subject: AbilitySubject.Preferences as string,
};

/** MySQL "table doesn't exist": tenants created before the A1 migration. */
export const isMissingTable = (e: any) =>
  e?.errno === 1146 || e?.code === 'ER_NO_SUCH_TABLE';

export interface SetClosingDateInput {
  closingDate: string;
  mode: ClosingDateMode;
  password?: string;
}

@Injectable()
export class ClosingDateService implements ClosingDateOverrideHook {
  private readonly logger = new Logger(ClosingDateService.name);

  constructor(
    private readonly cls: ClsService,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly auditLog: AuditLogService,
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly lockingRepo: TransactionsLockingRepository,
    private readonly authorizationGuard: AuthorizationGuard,
    private readonly passwordLimiter: ClosingDatePasswordLimiter,
  ) {}

  /** Reads the stored configuration; null when none (or table missing). */
  public async getConfig(): Promise<ClosingDateConfig | null> {
    try {
      const row = await this.tenantKnex()(CLOSING_DATE_TABLE).first();
      if (!row) return null;
      return {
        closingDate: row.closingDate
          ? moment(row.closingDate).format('YYYY-MM-DD')
          : null,
        mode: row.mode,
        passwordHash: row.passwordHash ?? null,
      };
    } catch (e) {
      if (isMissingTable(e)) return null;
      throw e;
    }
  }

  public async getClosingDate() {
    const config = await this.getConfig();
    const lock = await this.lockingRepo.getTransactionsLocking(
      TransactionsLockingGroup.All,
    );
    const enabled = !!(config?.closingDate && lock?.isEnabled);
    return {
      closingDate: enabled ? config.closingDate : null,
      mode: config?.mode ?? 'warn',
      hasPassword: !!config?.passwordHash,
      isEnabled: enabled,
    };
  }

  public async setClosingDate(input: SetClosingDateInput) {
    if (!moment(input.closingDate, 'YYYY-MM-DD', true).isValid()) {
      throw new ServiceError(
        'CLOSING_DATE_INVALID',
        'closing_date must be a YYYY-MM-DD date.',
      );
    }
    if (!['warn', 'password'].includes(input.mode)) {
      throw new ServiceError(
        'CLOSING_DATE_MODE_INVALID',
        'mode must be "warn" or "password".',
      );
    }
    const existing = await this.getConfig();
    let passwordHash = existing?.passwordHash ?? null;
    if (input.password) {
      if (input.password.length < 6) {
        throw new ServiceError(
          'CLOSING_DATE_PASSWORD_TOO_SHORT',
          'The closing date password must be at least 6 characters.',
        );
      }
      passwordHash = await bcrypt.hash(input.password, 10);
    }
    if (input.mode === 'password' && !passwordHash) {
      throw new ServiceError(
        'CLOSING_DATE_PASSWORD_REQUIRED_TO_SET',
        'Set a closing date password to use password mode.',
      );
    }
    const row = {
      closingDate: input.closingDate,
      mode: input.mode,
      passwordHash,
      updatedBy: this.cls.get<number>('userId') ?? null,
      updatedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
    };
    // The Evenbooks row and the engine lock settings commit together or not at all.
    await this.tenantKnex().transaction(async (trx) => {
      const current = await trx(CLOSING_DATE_TABLE).first('id');
      if (current) {
        await trx(CLOSING_DATE_TABLE).where('id', current.id).update(row);
      } else {
        await trx(CLOSING_DATE_TABLE).insert(row);
      }
      await this.saveEngineLock(trx, {
        active: true,
        lockToDate: input.closingDate,
        reason: 'Closing date',
      });
    });
    await this.auditLog.record({
      action: 'closing_date_set',
      subject: CLOSING_DATE_AUDIT_SUBJECT,
      metadata: {
        closingDate: input.closingDate,
        previousClosingDate: existing?.closingDate ?? null,
        mode: input.mode,
        passwordChanged: !!input.password,
      },
    });
    return this.getClosingDate();
  }

  public async clearClosingDate() {
    const existing = await this.getConfig();
    await this.tenantKnex().transaction(async (trx) => {
      if (existing) {
        await trx(CLOSING_DATE_TABLE).update({
          closingDate: null,
          updatedBy: this.cls.get<number>('userId') ?? null,
          updatedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        });
      }
      await this.saveEngineLock(trx, {
        active: false,
        reason: 'Closing date cleared',
      });
    });
    await this.auditLog.record({
      action: 'closing_date_cleared',
      subject: CLOSING_DATE_AUDIT_SUBJECT,
      metadata: { previousClosingDate: existing?.closingDate ?? null },
    });
    return this.getClosingDate();
  }

  /**
   * Writes the engine's `all` transactions lock settings (the same keys
   * TransactionsLockingRepository uses) inside the given transaction.
   */
  private async saveEngineLock(
    trx: Knex.Transaction,
    lock: { active: boolean; lockToDate?: string; reason: string },
  ) {
    const store = await this.settingsStore(trx);
    const group = 'transactions-locking';
    const all = TransactionsLockingGroup.All;
    store.set({ group, key: `${all}.active`, value: lock.active });
    if (lock.active) {
      // Already validated as YYYY-MM-DD; stored as-is (no timezone shift).
      store.set({ group, key: `${all}.lock_to_date`, value: lock.lockToDate });
      store.set({ group, key: `${all}.lock_reason`, value: lock.reason });
    } else {
      store.set({ group, key: `${all}.unlock_from_date`, value: '' });
      store.set({ group, key: `${all}.unlock_to_date`, value: '' });
      store.set({ group, key: `${all}.unlock_reason`, value: lock.reason });
    }
    store.set({
      group,
      key: 'locking-type',
      value: lock.active
        ? TransactionsLockingType.All
        : TransactionsLockingType.Partial,
    });
    await store.save(trx);
  }

  /** Hook consulted by the engine's TransactionsLockingGuard. */
  public async tryOverride({
    transactionDate,
    lockingGroup,
  }: {
    transactionDate: unknown;
    lockingGroup: string;
  }): Promise<boolean> {
    let req: any;
    try {
      req = this.cls.get(CLS_REQ);
    } catch {
      req = null;
    }
    const config = await this.getConfig();
    if (!config?.closingDate || !req?.headers) return false;

    const toDay = (v: unknown) =>
      v ? moment(v as any).format('YYYY-MM-DD') : null;
    const activeLock =
      await this.lockingRepo.getTransactionsLocking(lockingGroup);
    const date = toDay(transactionDate);
    const lock = {
      lockingGroup,
      transactionDate: date,
      activeLockToDate: activeLock?.isEnabled
        ? toDay(activeLock.lockToDate)
        : null,
    };
    if (!isClosingDateLock(config, lock)) return false;

    const metadata = {
      closingDate: config.closingDate,
      transactionDate: date,
      lockingGroup,
      method: req.method,
      route: req.originalUrl ?? req.url,
    };
    // Permission first, before any password check, and one answer whatever was sent:
    // otherwise the error would tell a user without permission whether a guess was right.
    if (!(await this.canOverride(req))) {
      await this.recordQuietly('closing_date_override_denied', metadata);
      throw new ServiceError(
        'CLOSING_DATE_OVERRIDE_FORBIDDEN',
        MESSAGES.CLOSING_DATE_OVERRIDE_FORBIDDEN,
        { closingDate: config.closingDate, transactionDate: date },
        HttpStatus.FORBIDDEN,
      );
    }
    const limiterKey = `${this.cls.get('organizationId') ?? '-'}:${
      this.cls.get('userId') ?? '-'
    }`;
    const sentPassword =
      config.mode === 'password' &&
      typeof req.headers[CLOSING_DATE_PASSWORD_HEADER] === 'string' &&
      req.headers[CLOSING_DATE_PASSWORD_HEADER].length > 0;
    if (sentPassword && (await this.passwordLimiter.isLocked(limiterKey))) {
      await this.recordQuietly('closing_date_override_locked', metadata);
      throw new ServiceError(
        'CLOSING_DATE_PASSWORD_LOCKED',
        MESSAGES.CLOSING_DATE_PASSWORD_LOCKED,
        { closingDate: config.closingDate, transactionDate: date },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const decision = await decideClosingDateOverride(
      config,
      lock,
      req.headers,
      async (plain, hash) => {
        // A request carries one password. Remember a rejection (never an
        // acceptance) for this organization and hash, so later checks in the
        // same request refuse without running bcrypt again.
        const org = this.cls.get('organizationId') ?? '-';
        const rejected = this.cls.get('obClosingRejected');
        if (
          rejected &&
          rejected.org === org &&
          rejected.hash === hash &&
          rejected.plain === plain
        ) {
          return false;
        }
        const ok = await bcrypt.compare(plain, hash);
        if (!ok) this.cls.set('obClosingRejected', { org, hash, plain });
        return ok;
      },
    );
    if (decision.outcome === 'engine') return false;

    if (decision.outcome === 'allow') {
      if (decision.method === 'password') {
        await this.passwordLimiter.reset(limiterKey);
      }
      // One audit row per request, group and date (the guard may run several times).
      const key = `${lockingGroup}:${date}`;
      const seen: Set<string> =
        this.cls.get('obClosingOverrides') ?? new Set<string>();
      if (!seen.has(key)) {
        seen.add(key);
        this.cls.set('obClosingOverrides', seen);
        // No trx: the override is logged even if the business change later rolls back.
        await this.auditLog.record({
          action: 'closing_date_override',
          subject: CLOSING_DATE_AUDIT_SUBJECT,
          metadata: { ...metadata, overrideMethod: decision.method },
        });
      }
      return true;
    }
    if (decision.error === 'CLOSING_DATE_PASSWORD_INVALID') {
      // One wrong password counts once per request, however many dates the
      // request checks; every check still refuses.
      if (!this.cls.get('obClosingFailureCounted')) {
        this.cls.set('obClosingFailureCounted', true);
        await this.passwordLimiter.recordFailure(limiterKey);
      }
      await this.recordQuietly('closing_date_override_failed', metadata);
    }
    throw new ServiceError(
      decision.error,
      MESSAGES[decision.error],
      {
        closingDate: config.closingDate,
        mode: config.mode,
        transactionDate: date,
      },
      decision.error === 'CLOSING_DATE_PASSWORD_INVALID'
        ? HttpStatus.FORBIDDEN
        : HttpStatus.BAD_REQUEST,
    );
  }

  /** The override needs Preferences/Mutate, the permission that sets the closing date. */
  private async canOverride(req: any): Promise<boolean> {
    try {
      const ability =
        req.ability ?? (await this.authorizationGuard.getAbilityForUser());
      return !!ability?.can(
        CLOSING_DATE_OVERRIDE_PERMISSION.action,
        CLOSING_DATE_OVERRIDE_PERMISSION.subject,
      );
    } catch (e) {
      this.logger.error(e);
      return false;
    }
  }

  private async recordQuietly(
    action: string,
    metadata: Record<string, unknown>,
  ) {
    await this.auditLog
      .record({ action, subject: CLOSING_DATE_AUDIT_SUBJECT, metadata })
      .catch((e) => this.logger.error(e));
  }
}
