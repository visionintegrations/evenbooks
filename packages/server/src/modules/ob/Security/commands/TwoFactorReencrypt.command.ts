import { Command, Option } from 'nest-commander';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BaseCommand } from '@/modules/CLI/commands/BaseCommand';
import { TwoFactorCryptoService } from '@/modules/Auth/two-factor/TwoFactorCrypto.service';

interface ReencryptOptions {
  oldKeyEnv?: string;
  dryRun?: boolean;
}

/**
 * Builds a crypto service over fixed key material (instead of the live config).
 */
const cryptoWith = (encryptionKey: string, jwtSecret: string) =>
  new TwoFactorCryptoService({
    get: (path: string) =>
      path === 'twoFactor.encryptionKey'
        ? encryptionKey
        : path === 'jwt.secret'
          ? jwtSecret
          : undefined,
  } as unknown as ConfigService);

/**
 * Re-encrypts every stored two-step secret with TWO_FACTOR_ENCRYPTION_KEY
 * (Evenbooks M8a, decision Q7):
 *  - secrets on the APP_JWT_SECRET fallback (key id `j`) move to the key;
 *  - with `--old-key-env NAME`, secrets under the previous dedicated key (read
 *    from the environment variable NAME, never from the command line) move to
 *    the current key, for a key rotation.
 * Rows already readable with the current key are left alone, so it is safe to
 * run again.
 */
@Injectable()
@Command({
  name: 'ob:two-factor:reencrypt',
  description:
    'Re-encrypt the stored two-step secrets with TWO_FACTOR_ENCRYPTION_KEY.',
})
export class TwoFactorReencryptCommand extends BaseCommand {
  constructor(configService: ConfigService) {
    super(configService);
  }

  @Option({
    flags: '--old-key-env <name>',
    description:
      'Name of the environment variable that holds the previous TWO_FACTOR_ENCRYPTION_KEY.',
  })
  parseOldKeyEnv(value: string): string {
    return value;
  }

  @Option({ flags: '--dry-run', description: 'Report only, change nothing.' })
  parseDryRun(): boolean {
    return true;
  }

  async run(_params: string[], options: ReencryptOptions): Promise<void> {
    const newKey = this.configService.get<string>('twoFactor.encryptionKey');
    const jwtSecret = this.configService.get<string>('jwt.secret') || '';

    if (!newKey) {
      this.exit('Set TWO_FACTOR_ENCRYPTION_KEY first.');
    }
    const oldKey = options.oldKeyEnv
      ? process.env[options.oldKeyEnv] || ''
      : '';
    if (options.oldKeyEnv && !oldKey) {
      this.exit(`The environment variable ${options.oldKeyEnv} is empty.`);
    }
    const current = cryptoWith(newKey, jwtSecret);
    const previous = oldKey ? cryptoWith(oldKey, jwtSecret) : null;

    const reencrypt = (value: string | null): string | null => {
      if (!value) return null;
      try {
        const keyId = String(value).split(':')[1];
        if (keyId === 'k') {
          current.decrypt(value);
          return null; // Already on the current key.
        }
      } catch {
        // Not readable with the current key: try the previous one below.
      }
      const plain = (() => {
        try {
          return current.decrypt(value);
        } catch {
          if (!previous) throw new Error('unreadable');
          return previous.decrypt(value);
        }
      })();
      return current.encrypt(plain);
    };

    const knex = this.initSystemKnex();
    let updated = 0;
    let failed = 0;
    try {
      const rows = await knex('users_two_factor').select(
        'userId',
        'secret',
        'pendingSecret',
      );
      for (const row of rows) {
        try {
          const secret = reencrypt(row.secret);
          const pendingSecret = reencrypt(row.pendingSecret);
          const patch: Record<string, string> = {};
          if (secret) patch.secret = secret;
          if (pendingSecret) patch.pendingSecret = pendingSecret;
          if (Object.keys(patch).length === 0) continue;
          if (!options.dryRun) {
            await knex('users_two_factor')
              .where('userId', row.userId)
              .update(patch);
          }
          updated += 1;
        } catch {
          failed += 1;
          console.error(`User ${row.userId}: secret not readable, skipped.`);
        }
      }
      await knex.destroy();
    } catch (error) {
      this.exit(error);
    }
    const verb = options.dryRun ? 'would be re-encrypted' : 're-encrypted';
    if (failed > 0) {
      this.exit(`${updated} ${verb}, ${failed} not readable.`);
    }
    this.success(`${updated} two-step secrets ${verb}.`);
  }
}
