import { Injectable } from '@nestjs/common';
import {
  AppNameService,
  AppNameState,
  MAX_APP_NAME_LENGTH,
  normalizeAppName,
} from '@/modules/ob/AppName/AppName.service';
import { SystemAdminActor } from './SystemAdminAudit.service';
import {
  SystemAdminWriteRefused,
  SystemAdminWriteService,
} from './SystemAdminWrite.service';

/** The system admin's setting for the program's display name. */
@Injectable()
export class SystemAppNameService {
  constructor(
    private readonly appName: AppNameService,
    private readonly writes: SystemAdminWriteService,
  ) {}

  get(): Promise<AppNameState> {
    return this.appName.getState();
  }

  /**
   * `{ name, reason }` sets the name; `{ name: null, reason }` goes back to
   * the default. Checked here, not by a DTO, so a refusal is recorded.
   */
  set(actor: SystemAdminActor, body: unknown): Promise<AppNameState> {
    const { name, reason } = (body ?? {}) as Record<string, unknown>;

    return this.writes.run(
      actor,
      { action: 'app_name.set', target: name ?? 'default', reason },
      async (trx) => {
        if (name === null) {
          await this.appName.clear(trx);
          return this.appName.describe(null);
        }
        const valid = normalizeAppName(name);

        if (valid === null) {
          throw new SystemAdminWriteRefused(
            'NAME_INVALID',
            `The name must be 1 to ${MAX_APP_NAME_LENGTH} characters, with no line breaks and no < or >.`,
          );
        }
        await this.appName.store(valid, actor.userId, trx);
        return this.appName.describe(valid);
      },
    );
  }
}
