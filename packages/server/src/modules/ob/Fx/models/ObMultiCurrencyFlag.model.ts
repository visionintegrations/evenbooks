import { Setting } from '@/modules/Settings/models/Setting';

export const FX_SETTINGS_GROUP = 'ob_fx';
export const FX_ENABLED_KEY = 'multi_currency_enabled';

/**
 * Evenbooks M8-FX R6: the multi-currency switch row of the settings table,
 * as a model the base-currency lock can query ("switch is on" locks it).
 */
export class ObMultiCurrencyFlag extends Setting {
  static get preventMutateBaseCurrency() {
    return true;
  }

  static get modifiers() {
    return {
      preventMutateBaseCurrency(query) {
        query
          .where('group', FX_SETTINGS_GROUP)
          .where('key', FX_ENABLED_KEY)
          .whereIn('value', ['true', '1'])
          .first();
      },
    };
  }
}
