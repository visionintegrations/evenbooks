import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { pick } from 'lodash';
import { events } from '@/common/events/events';
import { UnitOfWork } from '../../Tenancy/TenancyDB/UnitOfWork.service';
import { SettingsStore } from '../SettingsStore';
import { IOptionDTO, ISettingsDTO, SETTINGS_PROVIDER } from '../Settings.types';

@Injectable()
export class SaveSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: () => SettingsStore,
    private readonly eventEmitter: EventEmitter2,
    private readonly uow: UnitOfWork,
  ) {}

  /**
   * Saves the given settings.
   * @param {ISettingsDTO} settingsDTO
   */
  public async saveSettings(settingsDTO: ISettingsDTO) {
    const settingsStore = await this.settingsStore();
    const notDefinedOptions = await this.validateNotDefinedSettings(
      settingsDTO.options,
    );
    const errorReasons: { type: string; code: number; keys: any[] }[] = [];
    if (notDefinedOptions.length) {
      errorReasons.push({
        type: 'OPTIONS.KEY.NOT.DEFINED',
        code: 200,
        keys: notDefinedOptions.map((o) => ({ ...pick(o, ['key', 'group']) })),
      });
    }
    if (errorReasons.length) {
      throw new Error(JSON.stringify(errorReasons));
    }
    settingsDTO.options.forEach((option: IOptionDTO) => {
      settingsStore.set({ ...option });
    });
    // All or nothing. The store is built per call, so a rollback leaves no
    // cached state behind.
    await this.uow.withTransaction(async (trx) => {
      await settingsStore.save(trx);
    });
    if (
      settingsDTO.options.some(
        ({ group, key }) =>
          group === 'organization' && key === 'accounting_basis',
      )
    ) {
      await this.eventEmitter.emitAsync(events.settings.accountingBasisUpdated);
    }
  }

  /**
   * Validates the given options is defined or either not.
   * @param {Array} options
   * @return {Boolean}
   */
  private async validateNotDefinedSettings(options) {
    const notDefined = [];
    const settingStore = await this.settingsStore();

    options.forEach((option) => {
      const setting = settingStore.config.getMetaConfig(
        option.key,
        option.group,
      );
      if (!setting) {
        notDefined.push(option);
      }
    });
    return notDefined;
  }
}
