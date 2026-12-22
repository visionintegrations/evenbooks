/**
 * Engine banking calls: the C1 bank feed (`/api/ob/bank-feed`), rule settings (`/api/ob/bank-rules`) and
 * reconcile additions (`/api/ob/reconciliations`), plus the engine's own rules, exclude and reconciliation
 * endpoints. Money is converted to cents on the way in and back to decimals on the way out.
 */
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import { request } from '../engine/http';
import type { BankingSource } from './source';
import type {
  AddInput,
  BankRule,
  FeedAccount,
  FeedLine,
  FeedProvider,
  FeedResult,
  FeedStatus,
  FeedSuggestion,
  ImportInput,
  ImportPreview,
  ImportResult,
  MatchCandidate,
  ReconcileAdjustmentInput,
  ReconcileMeta,
  ReconcileReport,
  ReconcileRowKey,
  ReconciliationDetail,
  ReconciliationSummary,
  RuleInput,
} from './types';
import { referenceTypeLabel } from './labels';

/* eslint-disable @typescript-eslint/no-explicit-any -- engine payloads are mapped field by field below. */

const id = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: string) => Number(v);
const centsOrNull = (v: unknown) => (v === null || v === undefined ? null : toCents(v));

export function mapFeedLine(r: any, status: FeedStatus): FeedLine {
  const s = r.suggestion;
  const suggestion: FeedSuggestion | null = !s
    ? null
    : s.action === 'exclude'
      ? { action: 'exclude', ruleName: s.ruleName ?? null }
      : s.action === 'transfer'
        ? { action: 'transfer', ruleName: s.ruleName ?? null, accountName: s.accountName ?? null }
        : {
            action: 'add',
            ruleName: s.ruleName ?? null,
            accountName: s.accountName ?? null,
            split: Array.isArray(s.lines) && s.lines.length > 1,
          };
  const res = r.result;
  const result: FeedResult | null = !res
    ? null
    : res.type === 'posting'
      ? {
          type: 'posting',
          kind: res.kind,
          ruleName: res.ruleName ?? null,
          lines: (res.lines ?? []).map((l: any) => ({
            accountId: String(l.accountId),
            accountName: l.accountName ?? null,
            amount: toCents(l.amount),
          })),
        }
      : res.type === 'match'
        ? {
            type: 'match',
            matches: (res.matches ?? []).map((m: any) => ({
              referenceType: m.referenceType,
              referenceId: String(m.referenceId),
              label: m.label ?? null,
            })),
          }
        : { type: 'engine', referenceType: res.referenceType ?? null };
  return {
    id: String(r.id),
    date: r.date,
    description: r.description ?? '',
    payee: str(r.payee) ?? null,
    referenceNo: str(r.referenceNo) ?? null,
    amount: toCents(r.amount ?? Number(r.received ?? 0) - Number(r.spent ?? 0)),
    status,
    suggestion,
    result,
  };
}

const mapCandidate =
  (perfect: boolean) =>
  (m: any): MatchCandidate => ({
    // The type the match takes; `transactionType` of a bank transaction is its subtype.
    referenceType: m.referenceType ?? m.transactionType,
    referenceId: String(m.transactionId),
    label: [referenceTypeLabel(m.transactionType), m.transactionNo || m.referenceNo]
      .filter(Boolean)
      .join(' '),
    date: m.date,
    amount: toCents(m.amount),
    perfect,
  });

const mapRule = (r: any): BankRule => {
  const s = r.settings ?? {};
  return {
    id: String(r.id),
    name: r.name,
    order: Number(r.order ?? 0),
    accountId: r.applyIfAccountId ? String(r.applyIfAccountId) : null,
    direction: r.applyIfTransactionType === 'deposit' ? 'in' : 'out',
    conditionsType: r.conditionsType === 'or' ? 'or' : 'and',
    conditions: (r.conditions ?? []).map((c: any) => ({
      field: c.field,
      comparator: c.comparator,
      value: String(c.value ?? ''),
    })),
    assignAccountId: id(r.assignAccountId),
    memo: r.assignMemo ?? '',
    action: s.action === 'exclude' ? 'exclude' : 'assign',
    autoAdd: Boolean(s.autoAdd),
    payeeId: id(s.payeeId),
    classId: id(s.classId),
    locationId: id(s.locationId),
    splitMode: s.splitMode ?? 'none',
    splits: (s.splits ?? []).map((x: any) => ({
      accountId: String(x.accountId),
      percent: x.percent === null || x.percent === undefined ? null : Number(x.percent),
      amount: centsOrNull(x.amount),
    })),
  };
};

const ruleBody = (r: RuleInput) => ({
  name: r.name,
  applyIfAccountId: r.accountId ? num(r.accountId) : undefined,
  applyIfTransactionType: r.direction === 'in' ? 'deposit' : 'withdrawal',
  conditionsType: r.conditionsType,
  conditions: r.conditions,
  assignCategory: r.direction === 'in' ? 'Deposit' : 'Expense',
  assignAccountId: num(r.assignAccountId ?? r.splits[0]?.accountId ?? '0'),
  assignMemo: r.memo || undefined,
});

const settingsBody = (r: RuleInput) => ({
  action: r.action,
  autoAdd: r.autoAdd,
  payeeId: r.payeeId ? num(r.payeeId) : null,
  classId: r.classId ? num(r.classId) : null,
  locationId: r.locationId ? num(r.locationId) : null,
  splitMode: r.splitMode,
  splits:
    r.splitMode === 'none'
      ? []
      : r.splits.map((x) => ({
          accountId: num(x.accountId),
          ...(r.splitMode === 'percent'
            ? { percent: x.percent ?? 0 }
            : { amount: x.amount === null ? null : centsToNumber(x.amount) }),
        })),
});

const mapRecSummary = (r: any): ReconciliationSummary => ({
  id: String(r.id),
  accountId: String(r.accountId),
  status: r.status,
  startDate: r.startDate,
  endDate: r.endDate,
  beginningBalance: toCents(r.beginningBalance),
  endingBalance: centsOrNull(r.endingBalance),
  clearedBalance: toCents(r.clearedBalance),
  difference: toCents(r.difference),
  reconciledAt: r.reconciledAt ?? null,
  transactionsCount: Number(r.transactionsCount ?? 0),
});

const mapReportRows = (rows: any[] = []) =>
  rows.map((r) => ({
    date: r.date,
    type: r.transactionTypeLabel ?? r.transactionType ?? r.referenceType,
    refNo: r.referenceNo ?? '',
    memo: r.note ?? '',
    amount: toCents(r.amount),
  }));

const countTotal = (x: any) => ({ count: Number(x?.count ?? 0), total: toCents(x?.total) });
const negateTotal = (x: { count: number; total: number }) => ({ count: x.count, total: -Math.abs(x.total) });

export const engineBanking: BankingSource = {
  async providers(): Promise<FeedProvider[]> {
    const res = await request<{ providers: any[] }>('GET', '/api/ob/bank-feed/providers');
    return res.providers.map((p) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      enabled: Boolean(p.enabled),
      note: p.note ?? null,
    }));
  },

  async accounts(): Promise<FeedAccount[]> {
    const res = await request<{ accounts: any[] }>('GET', '/api/ob/bank-feed/accounts');
    return res.accounts.map((a) => ({
      id: String(a.id),
      name: a.name,
      accountType: a.accountType,
      booksBalance: toCents(a.booksBalance),
      bankBalance: centsOrNull(a.bankBalance),
      bankBalanceDate: a.bankBalanceDate ?? null,
      toReview: Number(a.toReview ?? 0),
      lastImportAt: a.lastImportAt ?? null,
    }));
  },

  async transactions(accountId, status) {
    const res = await request<{ transactions: any[] }>('GET', '/api/ob/bank-feed/transactions', {
      query: { account_id: accountId, status },
    });
    return res.transactions.map((r) => mapFeedLine(r, status));
  },

  async matches(lineId) {
    const res = await request<{ perfectMatches: any[]; possibleMatches: any[] }>(
      'GET',
      '/api/ob/bank-feed/transactions/{id}/matches',
      { path: { id: lineId } },
    );
    return [
      ...(res.perfectMatches ?? []).map(mapCandidate(true)),
      ...(res.possibleMatches ?? []).map(mapCandidate(false)),
    ];
  },

  async add(lineId, input: AddInput) {
    await request('POST', '/api/ob/bank-feed/transactions/{id}/add', {
      path: { id: lineId },
      body: {
        payeeId: input.payeeId ? num(input.payeeId) : undefined,
        memo: input.memo || undefined,
        ...(input.lines
          ? {
              lines: input.lines.map((l) => ({
                accountId: num(l.accountId),
                amount: centsToNumber(Math.abs(l.amount)) * Math.sign(l.amount || 1),
                description: l.description || undefined,
                classId: l.classId ? num(l.classId) : undefined,
                locationId: l.locationId ? num(l.locationId) : undefined,
              })),
            }
          : {
              accountId: input.accountId ? num(input.accountId) : undefined,
              classId: input.classId ? num(input.classId) : undefined,
              locationId: input.locationId ? num(input.locationId) : undefined,
            }),
      },
    });
  },

  async transfer(lineId, accountId, memo) {
    await request('POST', '/api/ob/bank-feed/transactions/{id}/transfer', {
      path: { id: lineId },
      body: { accountId: num(accountId), memo: memo || undefined },
    });
  },

  async match(lineId, matches) {
    await request('POST', '/api/ob/bank-feed/transactions/{id}/match', {
      path: { id: lineId },
      body: {
        matches: matches.map((m) => ({ referenceType: m.referenceType, referenceId: num(m.referenceId) })),
      },
    });
  },

  async exclude(lineIds) {
    await request('PUT', '/api/banking/exclude/bulk', { body: { ids: lineIds.map(num) } });
  },

  async undo(lineId) {
    await request('POST', '/api/ob/bank-feed/transactions/{id}/undo', { path: { id: lineId } });
  },

  async accept(lineIds) {
    const res = await request<{ accepted: number; failed: number }>(
      'POST',
      '/api/ob/bank-feed/transactions/accept',
      { body: { ids: lineIds.map(num) } },
    );
    return { accepted: Number(res.accepted ?? 0), failed: Number(res.failed ?? 0) };
  },

  async preview(input: ImportInput): Promise<ImportPreview> {
    const res = await request<any>('POST', '/api/ob/bank-feed/imports/preview', {
      body: {
        accountId: num(input.accountId),
        content: input.content,
        fileName: input.fileName,
        csv: input.csv,
      },
    });
    return {
      format: res.format,
      columns: res.columns ?? [],
      sample: res.sample ?? [],
      needsMapping: Boolean(res.needsMapping),
      total: Number(res.total ?? 0),
      duplicates: Number(res.duplicates ?? 0),
      statementBalance: centsOrNull(res.statementBalance),
      rows: (res.rows ?? []).map((r: any) => ({
        date: r.date,
        description: r.description ?? '',
        amount: toCents(r.amount),
        duplicate: Boolean(r.duplicate),
      })),
    };
  },

  async importFile(input: ImportInput): Promise<ImportResult> {
    const res = await request<any>('POST', '/api/ob/bank-feed/imports', {
      body: {
        accountId: num(input.accountId),
        content: input.content,
        fileName: input.fileName,
        csv: input.csv,
      },
    });
    return {
      imported: Number(res.imported ?? 0),
      duplicates: Number(res.duplicates ?? 0),
      autoAdded: Number(res.autoAdded ?? 0),
      autoExcluded: Number(res.autoExcluded ?? 0),
    };
  },

  async rules() {
    const res = await request<{ bankRules: any[] }>('GET', '/api/ob/bank-rules');
    return res.bankRules.map(mapRule).sort((a, b) => a.order - b.order);
  },

  async saveRule(ruleId, input) {
    let idOut = ruleId;
    if (ruleId) {
      await request('PUT', '/api/banking/rules/{id}', { path: { id: ruleId }, body: ruleBody(input) });
    } else {
      const created = await request<any>('POST', '/api/banking/rules', { body: ruleBody(input) });
      idOut = String(created.id ?? created.data?.id);
    }
    await request('PUT', '/api/ob/bank-rules/{id}/settings', {
      path: { id: idOut! },
      body: settingsBody(input),
    });
    return idOut!;
  },

  async deleteRule(ruleId) {
    await request('DELETE', '/api/banking/rules/{id}', { path: { id: ruleId } });
  },

  async testRule(input) {
    const res = await request<{ matched: number }>('POST', '/api/ob/bank-rules/test', {
      body: {
        conditionsType: input.conditionsType,
        conditions: input.conditions,
        applyIfTransactionType: input.direction === 'in' ? 'deposit' : 'withdrawal',
        applyIfAccountId: input.accountId ? num(input.accountId) : undefined,
      },
    });
    return Number(res.matched ?? 0);
  },

  async reconciliations(accountId) {
    const res = await request<{ data: any[]; meta: any }>('GET', '/api/banking/reconciliations', {
      query: { account_id: accountId },
    });
    const m = res.meta ?? {};
    const meta: ReconcileMeta = {
      accountType: m.accountType ?? 'bank',
      beginningBalance: toCents(m.beginningBalance),
      suggestedStartDate: m.suggestedStartDate,
      suggestedEndDate: m.suggestedEndDate,
      lastReconciledEndDate: m.lastReconciledEndDate ?? null,
      inProgressId: id(m.inProgressId),
      isSupported: m.isSupported !== false,
      unsupportedReason: m.unsupportedReason ?? null,
    };
    return { list: (res.data ?? []).map(mapRecSummary), meta };
  },

  async startReconciliation(input) {
    const res = await request<any>('POST', '/api/banking/reconciliations', {
      body: {
        accountId: num(input.accountId),
        startDate: input.startDate,
        endDate: input.endDate,
        endingBalance: centsToNumber(input.endingBalance),
      },
    });
    return String(res.id ?? res.data?.id);
  },

  async reconciliation(recId): Promise<ReconciliationDetail> {
    const res = await request<any>('GET', '/api/banking/reconciliations/{id}', { path: { id: recId } });
    return {
      summary: mapRecSummary(res.reconciliation),
      accountName: res.meta?.accountName ?? '',
      accountType: res.meta?.accountType ?? 'bank',
      canUndo: Boolean(res.meta?.canUndo),
      isLatest: Boolean(res.meta?.isLatest),
      rows: (res.transactions ?? []).map((t: any) => ({
        key: t.key,
        referenceType: t.referenceType,
        referenceId: String(t.referenceId),
        index: Number(t.index ?? 0),
        accountTransactionId: t.accountTransactionId ? String(t.accountTransactionId) : null,
        date: t.date,
        type: t.transactionTypeLabel ?? t.transactionType ?? t.referenceType,
        refNo: t.referenceNumber ?? t.transactionNumber ?? '',
        memo: t.note ?? '',
        payee: t.payeeName ?? null,
        payment: toCents(t.credit),
        deposit: toCents(t.debit),
        checked: Boolean(t.isChecked || t.isReconciled),
        fromFeed: Boolean(t.isBankFeed),
      })),
    };
  },

  async saveReconciliation(recId, keys: ReconcileRowKey[], endingBalance, displayedIds) {
    await request('PUT', '/api/banking/reconciliations/{id}', {
      path: { id: recId },
      body: {
        endingBalance: centsToNumber(endingBalance),
        transactions: keys.map(keyBody),
        displayedTransactionIds: displayedIds.map(num),
      },
    });
  },

  async finishReconciliation(recId, keys, endingBalance, displayedIds) {
    await request('POST', '/api/banking/reconciliations/{id}/finish', {
      path: { id: recId },
      body: {
        endingBalance: centsToNumber(endingBalance),
        transactions: keys.map(keyBody),
        displayedTransactionIds: displayedIds.map(num),
      },
    });
  },

  async undoReconciliation(recId) {
    await request('POST', '/api/banking/reconciliations/{id}/undo', { path: { id: recId }, body: {} });
  },

  async addAdjustments(recId, input: ReconcileAdjustmentInput) {
    await request('POST', '/api/ob/reconciliations/{id}/adjustments', {
      path: { id: recId },
      body: {
        date: input.date,
        serviceCharge: input.serviceCharge ? centsToNumber(input.serviceCharge) : undefined,
        serviceChargeAccountId:
          input.serviceCharge && input.serviceChargeAccountId ? num(input.serviceChargeAccountId) : undefined,
        interestEarned: input.interestEarned ? centsToNumber(input.interestEarned) : undefined,
        interestAccountId:
          input.interestEarned && input.interestAccountId ? num(input.interestAccountId) : undefined,
      },
    });
  },

  async report(recId): Promise<ReconcileReport> {
    const res = await request<any>('GET', '/api/ob/reconciliations/{id}/report', { path: { id: recId } });
    const s = res.summary ?? {};
    const d = res.details ?? {};
    const accountType = res.reconciliation?.accountType ?? 'bank';
    const card = accountType === 'credit-card';
    const paid = countTotal(s.paymentsCleared);
    const received = countTotal(s.depositsCleared);
    return {
      accountName: res.reconciliation?.accountName ?? '',
      accountType,
      startDate: res.reconciliation?.startDate,
      endDate: res.reconciliation?.endDate,
      status: res.reconciliation?.status,
      beginningBalance: toCents(s.beginningBalance),
      // The engine reports both totals as positive amounts; the side that lowers the balance shows negative.
      paymentsCleared: card ? paid : negateTotal(paid),
      depositsCleared: card ? negateTotal(received) : received,
      clearedBalance: toCents(s.clearedBalance),
      statementEndingBalance: centsOrNull(s.statementEndingBalance),
      difference: centsOrNull(s.difference),
      registerBalance: toCents(s.registerBalanceAsOfStatementDate),
      unclearedAsOf: countTotal(s.unclearedAsOfStatementDate),
      unclearedAfter: countTotal(s.unclearedAfterStatementDate),
      details: {
        paymentsCleared: mapReportRows(d.paymentsCleared),
        depositsCleared: mapReportRows(d.depositsCleared),
        unclearedAsOf: mapReportRows(d.unclearedAsOfStatementDate),
        unclearedAfter: mapReportRows(d.unclearedAfterStatementDate),
      },
    };
  },
};

const keyBody = (k: ReconcileRowKey) => ({
  referenceType: k.referenceType,
  referenceId: num(k.referenceId),
  index: k.index,
  ...(k.accountTransactionId ? { accountTransactionId: num(k.accountTransactionId) } : {}),
});
