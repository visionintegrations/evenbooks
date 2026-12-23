import { Command, Option } from 'nest-commander';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Knex } from 'knex';
import { BaseCommand } from './BaseCommand';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { PasswordReset } from '@/modules/Auth/models/PasswordReset';
import { IsolationLevel } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { emailProven, isSameEmail } from '@/modules/ob/Security/emailProof';
import { hasEnrolledFactor } from '@/modules/ob/Security/loginAccess';
import {
  onlyPendingInvites,
  withoutPendingInvites,
} from '@/modules/ob/PendingInvites/pendingInvites';

interface UsersEmailProofOptions {
  email?: string[];
  apply?: boolean;
  keepAccess?: boolean;
}
type Login = Pick<
  SystemUser,
  'id' | 'email' | 'active' | 'emailProvenAt' | 'googleId'
>;

/** Never the whole row: it has the password hash and the confirmation token. */
const COLUMNS = ['id', 'email', 'active', 'emailProvenAt', 'googleId'];

/** People choose these texts, so they must not control the terminal. */
const printable = (text: unknown) =>
  String(text ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');

/**
 * Evenbooks: lists the logins whose email isn't proven (`users.email_proven_at`)
 * and marks chosen ones as proven, for an operator who checked with the person.
 * It only shows what it would do unless `--apply` is given, and is safe to run
 * again. Run on the server only.
 *
 * The person keeps using the login as before: the password and the sessions
 * stay. A Google link or API keys stay only if the operator says so.
 */
@Injectable()
@Command({
  name: 'users:email-proof',
  description:
    'List the logins whose email is not proven, or mark chosen ones as proven.',
})
export class UsersEmailProofCommand extends BaseCommand {
  constructor(configService: ConfigService) {
    super(configService);
  }

  @Option({
    flags: '-e, --email <email>',
    description: 'Email of a login to mark as proven. Can be repeated.',
  })
  parseEmail(value: string, previous?: string[]): string[] {
    return [...(previous ?? []), value];
  }

  @Option({
    flags: '--apply',
    description: 'Save the change. Without it nothing is changed.',
  })
  parseApply(): boolean {
    return true;
  }

  @Option({
    flags: '--keep-access',
    description:
      'Also mark logins with a second factor, a linked Google account or API keys, which stay.',
  })
  parseKeepAccess(): boolean {
    return true;
  }

  async run(
    _passedParams: string[],
    options: UsersEmailProofOptions,
  ): Promise<void> {
    const emails = (options.email ?? [])
      .map((email) => email.trim())
      .filter(Boolean);

    if (!emails.length && (options.apply || options.email)) {
      return this.exit('Choose the logins with --email.');
    }
    const knex: Knex = this.initSystemKnex();
    let skipped = 0;
    let summary: string;

    try {
      if (emails.length) {
        const result = await this.mark(knex, emails, options);
        skipped = result.skipped;
        summary = options.apply
          ? `${result.marked} login(s) marked as proven.`
          : `Dry run: ${result.marked} login(s) would be marked as proven. Add --apply to save.`;
      } else {
        summary = await this.list(knex);
      }
      await knex.destroy();
    } catch (error) {
      await knex.destroy();
      return this.exit(error);
    }
    if (skipped) {
      return this.exit(`${summary} ${skipped} email(s) skipped, see above.`);
    }
    this.success(summary);
  }

  /** Prints the logins without a proof. */
  private async list(knex: Knex): Promise<string> {
    const unproven = () =>
      SystemUser.query(knex).select(COLUMNS).whereNull('emailProvenAt');
    const logins = await unproven().modify(withoutPendingInvites).orderBy('id');
    const pending = await unproven().modify(onlyPendingInvites);

    await this.print(knex, logins);
    return (
      `${logins.length} login(s) without a proven email.` +
      (pending.length
        ? ` ${pending.length} pending invitation(s) left out: nobody uses them yet.`
        : '')
    );
  }

  private async mark(
    knex: Knex,
    emails: string[],
    { apply, keepAccess }: UsersEmailProofOptions,
  ): Promise<{ marked: number; skipped: number }> {
    const chosen = new Map<number, Login>();
    let skipped = 0;
    const skip = (email: string, reason: string) => {
      this.log(`${printable(email)}: ${reason}, skipped.`);
      skipped++;
    };

    for (const email of emails) {
      const found = await this.find(knex, email);

      if (typeof found === 'string') {
        skip(email, found);
      } else if (found.emailProvenAt) {
        this.log(`${printable(email)}: already proven, nothing to do.`);
      } else {
        chosen.set(Number(found.id), found);
      }
    }
    // Also those refused below, so the operator sees what they have.
    await this.print(knex, [...chosen.values()]);

    let marked = 0;
    for (const login of chosen.values()) {
      const refusal = apply
        ? await this.save(knex, login, !!keepAccess)
        : await this.refusal(knex, login, !!keepAccess);

      if (refusal) skip(login.email, refusal);
      else marked++;
    }
    return { marked, skipped };
  }

  /** Marks the login, or returns why not. Decides again under a lock. */
  private save(
    knex: Knex,
    { id, email }: Login,
    keepAccess: boolean,
  ): Promise<string | null> {
    return knex.transaction(
      async (trx) => {
        const login: Login | undefined = await SystemUser.query(trx)
          .select(COLUMNS)
          .findById(id)
          .forUpdate();

        if (!login || login.email !== email || login.emailProvenAt) {
          return 'changed meanwhile';
        }
        const refusal = await this.refusal(trx, login, keepAccess);
        if (refusal) return refusal;

        await PasswordReset.query(trx).where({ email }).delete();
        await SystemUser.query(trx).findById(id).patch(emailProven());
        return null;
      },
      { isolationLevel: IsolationLevel.READ_COMMITTED },
    );
  }

  /** Why this login must not be marked, if there is a reason. */
  private async refusal(
    knex: Knex,
    login: Login,
    keepAccess: boolean,
  ): Promise<string | null> {
    if (!login.active) return 'the login is inactive';
    if (keepAccess) return null;

    const keys = (await this.apiKeys(knex, [login.id])).length;
    // Its row locks outside a transaction (the dry run) end with the query.
    const factor = await hasEnrolledFactor(login.id, knex as Knex.Transaction);
    const extras = [
      factor && 'a passkey or two-step sign-in',
      login.googleId && 'a linked Google account',
      keys && `${keys} API key(s)`,
    ].filter(Boolean);
    return extras.length
      ? `has ${extras.join(' and ')}, add --keep-access to keep that`
      : null;
  }

  /** The API keys that still work; only whose they are. */
  private async apiKeys(
    knex: Knex,
    userIds: number[],
  ): Promise<Array<{ userId: number }>> {
    return ApiKeyModel.query(knex)
      .select('userId')
      .whereIn('userId', userIds)
      .whereNull('revokedAt')
      .where((open) => {
        open.whereNull('expiresAt').orWhere('expiresAt', '>', new Date());
      });
  }

  /** The one login with exactly this email, or why there is none. */
  private async find(knex: Knex, email: string): Promise<Login | string> {
    const rows = () => SystemUser.query(knex).select(COLUMNS).where({ email });
    const same = (row: Login) => isSameEmail(row.email, email);

    const logins = (
      await rows().modify(withoutPendingInvites).orderBy('id')
    ).filter(same);
    if (logins.length === 1) return logins[0];
    if (logins.length > 1) {
      const ids = logins.map(({ id }) => id).join(', ');
      return `more than one login (ids ${ids})`;
    }
    const pending = (await rows().modify(onlyPendingInvites)).filter(same);
    return pending.length
      ? 'only a pending invitation'
      : 'no login with this email';
  }

  private async print(knex: Knex, logins: Login[]): Promise<void> {
    if (!logins.length) return;
    const ids = logins.map(({ id }) => id);

    const companies = await knex('user_tenants')
      .leftJoin('tenants', 'tenants.id', 'user_tenants.tenantId')
      .leftJoin('tenants_metadata', 'tenants_metadata.tenantId', 'tenants.id')
      .whereIn('user_tenants.userId', ids)
      .orderBy('user_tenants.tenantId')
      .select(
        'user_tenants.userId',
        'user_tenants.role',
        'tenants.organizationId',
        'tenants_metadata.name',
      );
    const factorOf = (rows: Array<{ userId: number }>) =>
      new Set(rows.map(({ userId }) => Number(userId)));
    const apps = factorOf(
      await knex('users_two_factor')
        .whereIn('userId', ids)
        .whereNotNull('enabledAt')
        .whereNotNull('secret')
        .select('userId'),
    );
    const passkeys = factorOf(
      await knex('users_webauthn_credentials')
        .whereIn('userId', ids)
        .select('userId'),
    );

    const keys = await this.apiKeys(knex, ids);

    this.log(
      'id | email | active | companies | second factor | Google | API keys',
    );
    for (const login of logins) {
      const id = Number(login.id);
      const names = companies
        .filter((row: any) => Number(row.userId) === id)
        .map(
          (row: any) =>
            `${printable(row.name || row.organizationId)} (${row.role})`,
        );
      const factors = [
        apps.has(id) && 'two-step',
        passkeys.has(id) && 'passkey',
      ].filter(Boolean);

      this.log(
        [
          id,
          printable(login.email),
          login.active ? 'active' : 'inactive',
          names.join(', ') || 'no company',
          factors.join(', ') || 'no second factor',
          login.googleId ? 'Google linked' : 'no Google link',
          `${keys.filter(({ userId }) => Number(userId) === id).length} API key(s)`,
        ].join(' | '),
      );
    }
  }
}
