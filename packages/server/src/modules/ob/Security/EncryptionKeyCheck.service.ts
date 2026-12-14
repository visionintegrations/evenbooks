import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';

export type EncryptionKeyVerdict = 'ok' | 'warn' | 'refuse';

/**
 * Decision Q7 (pure, for unit tests). Two-step secrets encrypted with the
 * APP_JWT_SECRET fallback become unreadable when that secret is rotated, so
 * production must use a dedicated TWO_FACTOR_ENCRYPTION_KEY once any user has
 * two-step data.
 */
export function encryptionKeyVerdict(input: {
  nodeEnv: string | undefined;
  hasKey: boolean;
  required: boolean;
  hasTwoFactorRows: boolean;
}): EncryptionKeyVerdict {
  if (input.hasKey) return 'ok';
  if (
    input.nodeEnv === 'production' &&
    input.required &&
    input.hasTwoFactorRows
  ) {
    return 'refuse';
  }
  return 'warn';
}

export const ENCRYPTION_KEY_REFUSAL =
  'TWO_FACTOR_ENCRYPTION_KEY is not set, but users have two-step verification data. ' +
  'Set TWO_FACTOR_ENCRYPTION_KEY (e.g. `openssl rand -base64 32`) and run ' +
  '`pnpm run cli:ob:two-factor:reencrypt`, or set TWO_FACTOR_REQUIRE_ENCRYPTION_KEY=false. See INSTALL.md.';

/**
 * Refuses to start in production without a dedicated two-step encryption key
 * when two-step data exists (Evenbooks M8a, decision Q7); warns otherwise.
 */
@Injectable()
export class EncryptionKeyCheckService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EncryptionKeyCheckService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(UserTwoFactor.name)
    private readonly userTwoFactorModel: typeof UserTwoFactor,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const hasKey = !!this.configService.get<string>('twoFactor.encryptionKey');
    if (hasKey) return;

    const required =
      String(process.env.TWO_FACTOR_REQUIRE_ENCRYPTION_KEY ?? 'true')
        .trim()
        .toLowerCase() !== 'false';
    const row = await this.userTwoFactorModel.query().select('userId').first();
    const verdict = encryptionKeyVerdict({
      nodeEnv: process.env.NODE_ENV,
      hasKey,
      required,
      hasTwoFactorRows: !!row,
    });
    if (verdict === 'refuse') {
      throw new Error(ENCRYPTION_KEY_REFUSAL);
    }
    this.logger.warn(
      'TWO_FACTOR_ENCRYPTION_KEY is not set: two-step secrets use a key derived from APP_JWT_SECRET. Set a dedicated key before production use (see INSTALL.md).',
    );
  }
}
