export interface IOptionDTO {
  key: string;
  value: string;
  group: string;
}

export interface ISettingsDTO {
  options: IOptionDTO[];
}

export const SETTINGS_PROVIDER = 'SETTINGS';

export enum PreferencesAction {
  // Company details and general settings.
  Mutate = 'Mutate',
  // Evenbooks: the closing date and the transaction locks.
  ManageClosingDate = 'manage-closing-date',
  // Evenbooks: currencies, branches, templates and other accounting set-up.
  ManageAccountingSettings = 'manage-accounting-settings',
}
