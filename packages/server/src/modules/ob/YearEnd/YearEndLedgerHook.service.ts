/**
 * Evenbooks (B4): the hook the engine's BalanceSheetRepository calls to add the virtual year-end closing rows.
 * Singleton: it injects only TenancyContext (cls-based), never request-scoped providers.
 */
import { Injectable, Logger } from '@nestjs/common';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { monthFromName } from './FiscalYear';
import {
  BalanceSheetYearEndHook,
  RETAINED_EARNINGS_SLUG,
  StatementRow,
  StatementRowsContext,
  adjustStatementRows,
} from './YearEndLedger';

@Injectable()
export class YearEndLedgerHookService implements BalanceSheetYearEndHook {
  private readonly logger = new Logger(YearEndLedgerHookService.name);

  constructor(private readonly tenancyContext: TenancyContext) {}

  async adjustStatementRows(
    rows: StatementRow[],
    ctx: StatementRowsContext,
  ): Promise<StatementRow[]> {
    if (!ctx.accounts?.length) return rows;
    if (!ctx.accounts.some((a) => a.slug === RETAINED_EARNINGS_SLUG)) {
      this.logger.warn(
        'No retained-earnings account: the Balance Sheet keeps the engine net income split.',
      );
      return rows;
    }
    const metadata = await this.tenancyContext.getTenantMetadata();
    return adjustStatementRows(rows, ctx, monthFromName(metadata?.fiscalYear));
  }
}
