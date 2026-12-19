import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { ObSystemSetting } from '@/modules/ob/CompanyCreation/models/ObSystemSetting.model';

export const DEFAULT_APP_NAME = 'Evenbooks';
export const APP_NAME_SETTING = 'app_name';
export const MAX_APP_NAME_LENGTH = 40;

/**
 * The name as it is stored, or null when it is not acceptable: 1 to 40
 * characters once trimmed, no control or line-break characters (a name goes
 * into email headers) and no `<` or `>` (it goes into HTML).
 */
export const normalizeAppName = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const name = value.trim();

  if (!name || [...name].length > MAX_APP_NAME_LENGTH) {
    return null;
  }
  // C0/C1 controls, line and paragraph separators, and angle brackets.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/.test(name)) {
    return null;
  }
  // Outside the basic plane (emoji: the system database stores 3 bytes per
  // character) and invisible or direction-changing characters (a name could
  // be made to read as another).
  if (
    /[\u{10000}-\u{10FFFF}]/u.test(name) ||
    /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(name)
  ) {
    return null;
  }
  return name;
};

export interface AppNameState {
  /** What users see now. */
  name: string;
  /** True when no custom name is set, or it can't be read. */
  isDefault: boolean;
  defaultName: string;
}

/**
 * The display name of the program, set by the system admin. Reading never
 * throws: when the setting can't be read or understood the default applies,
 * so signing in does not depend on it. Display only: never an identifier.
 */
@Injectable()
export class AppNameService {
  private readonly logger = new Logger(AppNameService.name);

  constructor(
    @Inject(ObSystemSetting.name)
    private readonly settingModel: typeof ObSystemSetting,
  ) {}

  /** The name admin chose, or null when none (or unreadable). Never throws. */
  async getCustom(): Promise<string | null> {
    try {
      const row = await this.settingModel
        .query()
        .findOne({ name: APP_NAME_SETTING });

      if (!row) {
        return null;
      }
      const name = normalizeAppName(row.value);

      if (name === null) {
        this.logger.error(
          'The stored program name is not valid; using the default.',
        );
      }
      return name;
    } catch (error) {
      this.logger.error(
        `Could not read the program name: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  /** The name to show. Never throws. */
  async get(): Promise<string> {
    return (await this.getCustom()) ?? DEFAULT_APP_NAME;
  }

  async getState(): Promise<AppNameState> {
    return this.describe(await this.getCustom());
  }

  describe(custom: string | null): AppNameState {
    return {
      name: custom ?? DEFAULT_APP_NAME,
      isDefault: custom === null,
      defaultName: DEFAULT_APP_NAME,
    };
  }

  /** Stores a name already checked with `normalizeAppName`, in the caller's transaction. */
  async store(name: string, userId: number, trx: Knex.Transaction) {
    await this.settingModel
      .query(trx)
      .insert({
        name: APP_NAME_SETTING,
        value: name,
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .onConflict('name')
      .merge(['value', 'updatedBy', 'updatedAt']);
  }

  /** Goes back to the default, in the caller's transaction. */
  async clear(trx: Knex.Transaction) {
    await this.settingModel
      .query(trx)
      .delete()
      .where({ name: APP_NAME_SETTING });
  }
}
