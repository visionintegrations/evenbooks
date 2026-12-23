import { ForbiddenException } from '@nestjs/common';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import {
  ObBillableChargesController,
  ObBillableSettingsController,
  canReadBillableSettings,
  sourceViewer,
} from './Billables.controller';
import { redactSource } from './BillableCharges.service';

const reqWith = (...subjects: string[]) =>
  ({
    ability: { can: (_a: string, s: string) => subjects.includes(s) },
  }) as any;

describe('M7-3b billable controller permissions', () => {
  it('listing charges needs SaleInvoice View', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSION_KEY,
        ObBillableChargesController.prototype.getList,
      ),
    ).toEqual([{ ability: 'View', subject: AbilitySubject.SaleInvoice }]);
  });

  it('source details and cost need View on the source type', () => {
    const can = sourceViewer(reqWith(AbilitySubject.SaleInvoice, 'Bill'));
    expect(can('expense')).toBe(false);
    expect(can('bill')).toBe(true);
    expect(sourceViewer(reqWith())('expense')).toBe(false);
  });

  it('redacts source number, date and cost but keeps description and amount', () => {
    const out = redactSource({
      id: 1,
      sourceId: 5,
      sourceNumber: 'EXP-1',
      sourceDate: '2026-12-01',
      costAmount: 200,
      markupAmount: 20,
      markupPercent: 10,
      description: 'Materials',
      amount: 220,
    });
    expect(out).toMatchObject({
      id: 1,
      description: 'Materials',
      amount: 220,
      sourceId: null,
      sourceNumber: null,
      sourceDate: null,
      costAmount: null,
      markupAmount: null,
      markupPercent: null,
    });
  });

  it('the list endpoint passes the caller ability to the service', async () => {
    const getList = jest.fn().mockResolvedValue({ data: [] });
    const ctrl = new ObBillableChargesController({ getList } as any);
    await ctrl.getList({}, reqWith(AbilitySubject.SaleInvoice));
    const canView = getList.mock.calls[0][1];
    expect(canView('expense')).toBe(false);
  });

  it('settings need View on invoices, expenses or bills', () => {
    expect(canReadBillableSettings(reqWith())).toBe(false);
    expect(canReadBillableSettings(reqWith('Expense'))).toBe(true);
    const getSettings = jest.fn().mockResolvedValue({ enabled: true });
    const ctrl = new ObBillableSettingsController({ getSettings } as any);
    expect(() => ctrl.get(reqWith())).toThrow(ForbiddenException);
    expect(getSettings).not.toHaveBeenCalled();
  });

  it('editing settings needs the accounting settings permission', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSION_KEY,
        ObBillableSettingsController.prototype.edit,
      ),
    ).toEqual([
      {
        ability: PreferencesAction.ManageAccountingSettings,
        subject: AbilitySubject.Preferences,
      },
    ]);
  });
});
