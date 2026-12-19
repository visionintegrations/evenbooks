import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Knex } from 'knex';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { BackupStatus, readBackupStatus } from './backupStatus';

export interface SystemMigrationsStatus {
  state: 'up_to_date' | 'pending' | 'unknown';
  appliedCount: number | null;
  pendingCount: number | null;
}

export interface SystemStatus {
  version: string;
  migrations: SystemMigrationsStatus;
  lastBackup: BackupStatus;
}

/** Release, system DB migrations and last backup of this installation. */
@Injectable()
export class SystemStatusService {
  private readonly logger = new Logger(SystemStatusService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
  ) {}

  async get(): Promise<SystemStatus> {
    const [migrations, lastBackup] = await Promise.all([
      this.getMigrations(),
      readBackupStatus(
        this.config.get<string>('SYSTEM_BACKUP_STATUS_FILE')?.trim(),
      ),
    ]);
    return { version: this.getVersion(), migrations, lastBackup };
  }

  private getVersion(): string {
    const version = String(this.config.get('EVENBOOKS_VERSION') ?? '').trim();
    return /^[\w.+-]{1,64}$/.test(version) ? version : 'unknown';
  }

  private async getMigrations(): Promise<SystemMigrationsStatus> {
    try {
      const [applied, pending] = await this.systemKnex.migrate.list();
      return {
        state: pending.length ? 'pending' : 'up_to_date',
        appliedCount: applied.length,
        pendingCount: pending.length,
      };
    } catch (error) {
      this.logger.error(
        `Could not read the system migrations: ${(error as Error)?.message}`,
      );
      return { state: 'unknown', appliedCount: null, pendingCount: null };
    }
  }
}
