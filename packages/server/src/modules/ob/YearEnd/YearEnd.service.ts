/**
 * Evenbooks (B4): fiscal year settings and the Balance Sheet equity split (docs/evenbooks/design/b4-year-end-close.md).
 */
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantRepository } from '@/modules/System/repositories/Tenant.repository';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ServiceError } from '@/modules/Items/ServiceError';
import { events } from '@/common/events/events';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AccountingBasis } from '@/common/types/AccountingBasis';
import { statementTransactionsQuery } from '@/modules/FinancialStatements/common/statementTransactionsQuery';
import {
  addDaysIso,
  fiscalYearContaining,
  isValidMonth,
  monthFromName,
  monthName,
  previousFiscalYear,
} from './FiscalYear';
import { milliToString, toMilli } from './fixed';
import { RETAINED_EARNINGS_SLUG } from './YearEndLedger';

export const FISCAL_YEAR_AUDIT_SUBJECT = 'FiscalYear';

export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The fiscal-year payload for a start month and a reference date. */
export function fiscalYearView(startMonth: number, date: string) {
  const current = fiscalYearContaining(date, startMonth);
  return {
    startMonth,
    startMonthName: monthName(startMonth),
    date,
    thisFiscalYear: current,
    thisFiscalYearToDate: { from: current.from, to: date },
    lastFiscalYear: previousFiscalYear(date, startMonth),
  };
}

@Injectable()
export class YearEndService {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly tenantRepository: TenantRepository,
    private readonly eventEmitter: EventEmitter2,
    private readonly auditLog: AuditLogService,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
  ) {}

  async startMonth(): Promise<number> {
    const metadata = await this.tenancyContext.getTenantMetadata();
    return monthFromName(metadata?.fiscalYear);
  }

  async getFiscalYear(date?: string) {
    return fiscalYearView(await this.startMonth(), date ?? todayIso());
  }

  async setStartMonth(startMonth: number) {
    if (!isValidMonth(startMonth)) {
      throw new ServiceError(
        'INVALID_FISCAL_YEAR_START_MONTH',
        'The start month must be a whole number from 1 to 12.',
      );
    }
    const tenant = await this.tenancyContext.getTenant(true);
    const previous = monthFromName(tenant.metadata?.fiscalYear);
    if (previous !== startMonth) {
      await this.tenantRepository.saveMetadata(tenant.id, {
        fiscalYear: monthName(startMonth),
      });
      await this.eventEmitter.emitAsync(events.organization.metadataUpdated);
      await this.auditLog.record({
        action: 'fiscal_year_changed',
        subject: FISCAL_YEAR_AUDIT_SUBJECT,
        metadata: { from: monthName(previous), to: monthName(startMonth) },
      });
    }
    return fiscalYearView(startMonth, todayIso());
  }

  /**
   * Retained Earnings vs current-year Net Income as the Balance Sheet shows them on `asOf`. With `branchesIds` the
   * figures match a branch-filtered Balance Sheet; without it they cover the whole company.
   */
  async equity(
    asOf: string,
    basis: AccountingBasis = AccountingBasis.Accrual,
    branchesIds?: number[],
  ) {
    const startMonth = await this.startMonth();
    const fiscalYearStart = fiscalYearContaining(asOf, startMonth).from;
    const accounts = await this.accountModel().query();
    const pnlIds = new Set(
      accounts
        .filter((a) =>
          ['income', 'expense'].includes(String(a.accountParentType)),
        )
        .map((a) => a.id),
    );
    const re = accounts.find((a) => a.slug === RETAINED_EARNINGS_SLUG);

    const totals = async (toDate: string) => {
      const rows = (await statementTransactionsQuery(
        this.accountTransactionModel,
        { toDate, basis, branchesIds },
      )) as unknown as {
        accountId: number;
        credit: unknown;
        debit: unknown;
      }[];
      let pnl = 0n;
      let retained = 0n;
      for (const r of rows) {
        const net = toMilli(r.credit) - toMilli(r.debit);
        if (pnlIds.has(r.accountId)) pnl += net;
        if (re && r.accountId === re.id) retained += net;
      }
      return { pnl, retained };
    };
    const [through, prior] = await Promise.all([
      totals(asOf),
      totals(addDaysIso(fiscalYearStart, -1)),
    ]);
    return {
      asOf,
      fiscalYearStart,
      startMonth,
      accountingBasis: basis,
      branchesIds: branchesIds?.length ? branchesIds : null,
      retainedEarningsAccountId: re?.id ?? null,
      retainedEarningsPosted: milliToString(through.retained),
      priorYearsNetIncome: milliToString(prior.pnl),
      retainedEarnings: milliToString(through.retained + prior.pnl),
      netIncome: milliToString(through.pnl - prior.pnl),
      cumulativeNetIncome: milliToString(through.pnl),
    };
  }
}
