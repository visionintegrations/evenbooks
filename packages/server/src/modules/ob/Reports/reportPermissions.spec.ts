import { Reflector } from '@nestjs/core';
import { Ability } from '@casl/ability';
import { ForbiddenException } from '@nestjs/common';
import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import {
  ObReportsController,
  SavedReportsController,
} from './ObReports.controller';
import {
  ObReportsAction,
  assertReportAbility,
  canModifySavedReport,
  reportActionFor,
} from './reportPermissions';

const staff = (actions: string[]) =>
  new Ability(actions.map((action) => ({ action, subject: 'Report' })) as any);
const admin = new Ability([{ action: 'manage', subject: 'all' }] as any);

describe('C3 report permissions', () => {
  it('picks the A/R or A/P ability by document type', () => {
    expect(reportActionFor('open-documents', 'invoice')).toBe(
      'read-ar-aging-summary',
    );
    expect(reportActionFor('open-documents', 'bill')).toBe(
      'read-ap-aging-summary',
    );
    expect(reportActionFor('document-list', 'invoice')).toBe(
      'read-customers-transactions',
    );
    expect(reportActionFor('document-list', 'bill_payment')).toBe(
      'read-vendors-transactions',
    );
  });

  it('a role with only A/R aging cannot read unpaid bills', async () => {
    const reports = { openDocuments: jest.fn().mockResolvedValue({}) };
    const ctrl = new ObReportsController(reports as any);
    const req: any = { ability: staff(['read-ar-aging-summary']) };
    await expect(
      ctrl.openDocuments({ type: 'invoice' } as any, req),
    ).resolves.toEqual({});
    expect(() => ctrl.openDocuments({ type: 'bill' } as any, req)).toThrow(
      ForbiddenException,
    );
  });

  it('saving needs the manage-saved-reports ability, reading only a report ability', () => {
    const reflector = new Reflector();
    const perms = (name: keyof SavedReportsController) =>
      reflector.get(
        REQUIRED_PERMISSION_KEY,
        SavedReportsController.prototype[name],
      );
    for (const name of ['create', 'edit', 'delete'] as const) {
      expect(perms(name)).toEqual([
        { ability: ObReportsAction.MANAGE_SAVED_REPORTS, subject: 'Report' },
      ]);
    }
    expect(perms('list')).toEqual([
      { ability: 'read-profit-loss', subject: 'Report' },
    ]);
  });

  it('only the creator or an admin may change a saved report', () => {
    const editor = staff([ObReportsAction.MANAGE_SAVED_REPORTS]);
    expect(canModifySavedReport({ createdBy: 7 }, 7, editor)).toBe(true);
    expect(canModifySavedReport({ createdBy: 7 }, 8, editor)).toBe(false);
    expect(canModifySavedReport({ createdBy: null }, 8, editor)).toBe(false);
    expect(canModifySavedReport({ createdBy: 7 }, 8, admin)).toBe(true);
  });

  it('assertReportAbility throws 403 without the ability', () => {
    expect(() =>
      assertReportAbility(staff([]), 'read-ap-aging-summary'),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertReportAbility(admin, 'read-ap-aging-summary'),
    ).not.toThrow();
  });
});
