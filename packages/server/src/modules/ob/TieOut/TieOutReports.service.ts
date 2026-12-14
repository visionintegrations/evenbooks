/**
 * Evenbooks M3: runs the engine's own report services for the tie-out and flattens them to own amounts per
 * account/contact plus named totals, in cents. See docs/evenbooks/design/m3-tie-out.md ("Evenbooks side").
 */
import { Injectable } from '@nestjs/common';
import { TrialBalanceSheetService } from '@/modules/FinancialStatements/modules/TrialBalanceSheet/TrialBalanceSheetInjectable';
import { ProfitLossSheetService } from '@/modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheetService';
import { BalanceSheetInjectable } from '@/modules/FinancialStatements/modules/BalanceSheet/BalanceSheetInjectable';
import { ARAgingSummaryService } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummaryService';
import { APAgingSummaryService } from '@/modules/FinancialStatements/modules/APAgingSummary/APAgingSummaryService';
import { normaliseHeader } from '../Migration/qbo/QboValues';
import { engineToCents, engineToMilli, milliToCents } from './money';
import { EngineReport, TieOutBasis, TieOutReport } from './TieOut.types';

export interface EngineQuery {
  report: TieOutReport;
  fromDate: string | null;
  toDate: string;
  basis: TieOutBasis;
}

interface Node {
  id?: string | number;
  nodeType?: string;
  total?: { amount?: number };
  balance?: number;
  children?: Node[];
}

/** Same key the comparer uses for contact names. */
export const contactKey = (s: string) =>
  s
    .split(':')
    .map((p) => normaliseHeader(p))
    .join(':');

const emptyReport = (): EngineReport => ({
  accounts: new Map(),
  contacts: new Map(),
  totals: {},
  subCent: new Set(),
});

/**
 * Walks a report tree and records each account's OWN amount: the engine's account totals include their
 * sub-accounts, so the direct children's totals are subtracted (in thousandths) before rounding to cents.
 */
export function collectAccounts(
  nodes: Node[] | undefined,
  out: EngineReport,
  amountOf: (n: Node) => unknown,
  isAccount: (n: Node) => boolean,
  present: (cents: bigint) => bigint[] = (c) => [c],
) {
  for (const node of nodes ?? []) {
    if (isAccount(node)) {
      const children = (node.children ?? []).filter(isAccount);
      const own =
        engineToMilli(amountOf(node)) -
        children.reduce((s, c) => s + engineToMilli(amountOf(c)), 0n);
      const { cents, subCent } = milliToCents(own);
      const id = Number(node.id);
      out.accounts.set(id, present(cents));
      if (subCent) out.subCent.add(`a${id}`);
    }
    collectAccounts(node.children, out, amountOf, isAccount, present);
  }
}

const findNode = (nodes: Node[] | undefined, id: string): Node | null => {
  for (const n of nodes ?? []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
};

const nodeCents = (nodes: Node[], id: string): bigint =>
  engineToCents(findNode(nodes, id)?.total?.amount ?? 0).cents;

@Injectable()
export class TieOutReportsService {
  constructor(
    private readonly trialBalance: TrialBalanceSheetService,
    private readonly profitLoss: ProfitLossSheetService,
    private readonly balanceSheet: BalanceSheetInjectable,
    private readonly arAging: ARAgingSummaryService,
    private readonly apAging: APAgingSummaryService,
  ) {}

  async run(q: EngineQuery): Promise<EngineReport> {
    switch (q.report) {
      case 'trial-balance':
        return this.runTrialBalance(q);
      case 'profit-loss':
        return this.runProfitLoss(q);
      case 'balance-sheet':
        return this.runBalanceSheet(q);
      default:
        return this.runAging(q);
    }
  }

  private async runTrialBalance(q: EngineQuery): Promise<EngineReport> {
    const sheet = await this.trialBalance.trialBalanceSheet({
      fromDate: q.fromDate ?? q.toDate,
      toDate: q.toDate,
      basis: q.basis as any,
      noneZero: false,
      noneTransactions: false,
      onlyActive: false,
    } as any);
    const out = emptyReport();
    // Net to debit - credit and show on the side it falls, as QuickBooks does.
    collectAccounts(
      sheet.data.accounts as unknown as Node[],
      out,
      (n) => n.balance,
      () => true,
      (net) => [net > 0n ? net : 0n, net < 0n ? -net : 0n],
    );
    let debit = 0n;
    let credit = 0n;
    for (const [d, c] of out.accounts.values()) {
      debit += d;
      credit += c;
    }
    out.totals.total = [debit, credit];
    return out;
  }

  private async runProfitLoss(q: EngineQuery): Promise<EngineReport> {
    const sheet = await this.profitLoss.profitLossSheet({
      fromDate: q.fromDate ?? q.toDate,
      toDate: q.toDate,
      basis: q.basis,
      noneZero: false,
      noneTransactions: false,
    } as any);
    const nodes = sheet.data as unknown as Node[];
    const out = emptyReport();
    collectAccounts(
      nodes,
      out,
      (n) => n.total?.amount,
      (n) => n.nodeType === 'ACCOUNT',
    );
    const t = (id: string) => [nodeCents(nodes, id)];
    const otherIncome = nodeCents(nodes, 'OTHER_INCOME');
    const otherExpenses = nodeCents(nodes, 'OTHER_EXPENSES');
    out.totals = {
      income: t('INCOME'),
      cogs: t('COST_OF_SALES'),
      gross_profit: t('GROSS_PROFIT'),
      expenses: t('EXPENSES'),
      net_operating_income: t('NET_OPERATING_INCOME'),
      other_income: [otherIncome],
      other_expenses: [otherExpenses],
      net_other_income: [otherIncome - otherExpenses],
      net_income: t('NET_INCOME'),
    };
    return out;
  }

  private async runBalanceSheet(q: EngineQuery): Promise<EngineReport> {
    const sheet = await this.balanceSheet.balanceSheet({
      fromDate: q.toDate,
      toDate: q.toDate,
      basis: q.basis,
      noneZero: false,
      noneTransactions: false,
      displayColumnsType: 'total',
    } as any);
    const nodes = sheet.data as unknown as Node[];
    const out = emptyReport();
    collectAccounts(
      nodes,
      out,
      (n) => n.total?.amount,
      (n) => n.nodeType === 'ACCOUNT',
    );
    out.netIncome = nodeCents(nodes, 'NET_INCOME');
    out.totals = {
      assets: [nodeCents(nodes, 'ASSETS')],
      liabilities: [nodeCents(nodes, 'LIABILITY')],
      equity: [nodeCents(nodes, 'EQUITY')],
      liabilities_equity: [nodeCents(nodes, 'LIABILITY_EQUITY')],
    };
    return out;
  }

  private async runAging(q: EngineQuery): Promise<EngineReport> {
    // Current + four 30-day buckets, the last open-ended: the same five columns as the export.
    const query = {
      asDate: q.toDate,
      agingDaysBefore: 30,
      agingPeriods: 4,
      noneZero: false,
    } as any;
    const sheet: any =
      q.report === 'ar-aging'
        ? await this.arAging.ARAgingSummary(query)
        : await this.apAging.APAgingSummary(query);
    const rows: any[] =
      (q.report === 'ar-aging' ? sheet.data.customers : sheet.data.vendors) ??
      [];
    const out = emptyReport();
    const columns = (row: any): { cents: bigint[]; subCent: boolean } => {
      const values = [
        row?.current?.amount,
        ...[0, 1, 2, 3].map((i) => row?.aging?.[i]?.total?.amount),
        row?.total?.amount,
      ].map(engineToCents);
      return {
        cents: values.map((v) => v.cents),
        subCent: values.some((v) => v.subCent),
      };
    };
    for (const row of rows) {
      const name = String(row.customerName ?? row.vendorName ?? '');
      const k = contactKey(name);
      const { cents, subCent } = columns(row);
      const prev = out.contacts.get(k);
      out.contacts.set(k, prev ? prev.map((v, i) => v + cents[i]) : cents);
      if (subCent) out.subCent.add(`c${k}`);
    }
    out.totals.total = columns(sheet.data.total).cents;
    return out;
  }
}
