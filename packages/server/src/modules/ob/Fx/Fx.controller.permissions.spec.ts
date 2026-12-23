import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Ability } from '@casl/ability';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { ManualJournalAction } from '@/modules/ManualJournals/types/ManualJournals.types';
import {
  ObFxReportsController,
  ObFxRevaluationsController,
} from './Fx.controller';

/** Evenbooks M8-FX 1b: the gain/loss reports and revaluation reads need a Report permission. */
describe('FX reports and revaluations authorization', () => {
  const guard = new PermissionGuard(new Reflector());
  const ctx = (controller: any, method: string, ability: Ability) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ ability }) }),
      getHandler: () => controller.prototype[method],
      getClass: () => controller,
    }) as any;
  const report = (action: string) =>
    new Ability([{ action, subject: AbilitySubject.Report }]);

  const cases: Array<[string, any, string, string]> = [
    [
      'realized',
      ObFxReportsController,
      'realized',
      ReportsAction.READ_PROFIT_LOSS,
    ],
    [
      'unrealized',
      ObFxReportsController,
      'unrealized',
      ReportsAction.READ_PROFIT_LOSS,
    ],
    [
      'revaluations list',
      ObFxRevaluationsController,
      'list',
      ReportsAction.READ_JOURNAL,
    ],
    [
      'revaluation get',
      ObFxRevaluationsController,
      'get',
      ReportsAction.READ_JOURNAL,
    ],
  ];

  it.each(cases)(
    '%s is denied (403) to a role without the permission',
    (_n, c, m) => {
      expect(() => guard.canActivate(ctx(c, m, new Ability([])))).toThrow(
        ForbiddenException,
      );
      // Another report permission does not open it.
      expect(() =>
        guard.canActivate(ctx(c, m, report(ReportsAction.READ_BALANCE_SHEET))),
      ).toThrow(ForbiddenException);
    },
  );

  it.each(cases)(
    '%s is allowed with the matching Report permission',
    (_n, c, m, action) => {
      expect(guard.canActivate(ctx(c, m, report(action)))).toBe(true);
    },
  );

  const preferences = {
    action: PreferencesAction.ManageAccountingSettings,
    subject: AbilitySubject.Preferences,
  };
  const journal = (action: string) => ({
    action,
    subject: AbilitySubject.ManualJournal,
  });

  it.each([
    ['create', ManualJournalAction.Create],
    ['void', ManualJournalAction.Delete],
  ])(
    'revaluation %s is denied (403) without the journal permission',
    (m, journalAction) => {
      const c = ObFxRevaluationsController;
      expect(() =>
        guard.canActivate(ctx(c, m, report(ReportsAction.READ_JOURNAL))),
      ).toThrow(ForbiddenException);
      // Preferences alone is not enough.
      expect(() =>
        guard.canActivate(ctx(c, m, new Ability([preferences]))),
      ).toThrow(ForbiddenException);
      // The journal permission alone is not enough either.
      expect(() =>
        guard.canActivate(ctx(c, m, new Ability([journal(journalAction)]))),
      ).toThrow(ForbiddenException);
    },
  );

  it.each([
    ['create', ManualJournalAction.Create],
    ['void', ManualJournalAction.Delete],
  ])(
    'revaluation %s is allowed with preferences and the journal permission',
    (m, journalAction) => {
      const ability = new Ability([preferences, journal(journalAction)]);
      expect(
        guard.canActivate(ctx(ObFxRevaluationsController, m, ability)),
      ).toBe(true);
    },
  );

  it('void needs the journal delete permission, not create', () => {
    const ability = new Ability([
      preferences,
      journal(ManualJournalAction.Create),
    ]);
    expect(() =>
      guard.canActivate(ctx(ObFxRevaluationsController, 'void', ability)),
    ).toThrow(ForbiddenException);
  });
});
