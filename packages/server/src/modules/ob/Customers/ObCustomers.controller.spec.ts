import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Ability } from '@casl/ability';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { CustomerAction } from '@/modules/Customers/types/Customers.types';
import { ObCustomerReportsController } from './ObCustomers.controller';

describe('ObCustomerReportsController authorization', () => {
  const guard = new PermissionGuard(new Reflector());
  const ctx = (method: string, ability: Ability) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ ability }) }),
      getHandler: () => ObCustomerReportsController.prototype[method],
      getClass: () => ObCustomerReportsController,
    }) as any;
  const customerView = {
    action: CustomerAction.View,
    subject: AbilitySubject.Customer,
  };

  const cases: Array<[string, string]> = [
    ['customerBalanceSummary', ReportsAction.READ_CUSTOMERS_SUMMARY_BALANCE],
    ['receivableAgingSummary', ReportsAction.READ_AR_AGING_SUMMARY],
  ];

  it.each(cases)(
    '%s is denied with customer view but without the Report permission',
    (method) => {
      expect(() =>
        guard.canActivate(ctx(method, new Ability([customerView]))),
      ).toThrow(ForbiddenException);
    },
  );

  it.each(cases)(
    '%s is denied with the Report permission but without customer view',
    (method, action) => {
      const ability = new Ability([{ action, subject: AbilitySubject.Report }]);
      expect(() => guard.canActivate(ctx(method, ability))).toThrow(
        ForbiddenException,
      );
    },
  );

  it.each(cases)(
    '%s is allowed with the matching Report permission and customer view',
    (method, action) => {
      const ability = new Ability([
        { action, subject: AbilitySubject.Report },
        customerView,
      ]);
      expect(guard.canActivate(ctx(method, ability))).toBe(true);
    },
  );

  it('the other report permission does not open the wrong report', () => {
    const ability = new Ability([
      {
        action: ReportsAction.READ_AR_AGING_SUMMARY,
        subject: AbilitySubject.Report,
      },
      customerView,
    ]);
    expect(() =>
      guard.canActivate(ctx('customerBalanceSummary', ability)),
    ).toThrow(ForbiddenException);
  });
});
