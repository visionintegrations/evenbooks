/**
 * Sample-data banking source (C1) for demo sessions. It implements `BankingSource` in memory from
 * `fixtures/banking.ts`, so the Bank transactions, Rules and Reconcile screens work without an engine.
 * Nothing here posts to a ledger; it only mirrors the engine's state changes closely enough for the screens.
 */
import type { BankingSource } from '@/data/banking/source';
import type {
  BankRule,
  FeedAccount,
  FeedLine,
  FeedResult,
  FeedStatus,
  FeedSuggestion,
  ImportInput,
  ImportPreview,
  MatchCandidate,
  ReconcileRow,
  ReconcileRowKey,
  ReconciliationDetail,
  ReconciliationSummary,
  RuleInput,
} from '@/data/banking/types';
import { BANK_ACCOUNTS, FEED, type FeedTxn } from './fixtures/banking';
import { ACCOUNTS, VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** Fixture card ids map onto the sample chart of accounts (`fixtures/purchases.ts`). */
const ACCOUNT_ID: Record<string, string> = { ba1: 'ba1', ba2: 'ba2', ba3: 'cc1' };
/** Category names in the fixture map onto sample accounts where one exists. */
const CATEGORY_ID: Record<string, string> = {
  'Vehicle expenses:Fuel': 'exp4',
  Sales: 'inc1',
  'Repairs & maintenance': 'exp2',
  'Software & apps': 'exp2',
  'Business Savings': 'ba2',
};

interface MockLine extends FeedLine {
  accountId: string;
  candidates: MatchCandidate[];
}

interface MockRec extends ReconciliationSummary {
  checked: string[];
}

interface State {
  lines: MockLine[];
  rules: BankRule[];
  recs: MockRec[];
  nextId: number;
}

function suggestionOf(f: FeedTxn): FeedSuggestion | null {
  const s = f.suggestion;
  if (s.kind === 'category')
    return { action: 'add', ruleName: s.rule ?? null, accountName: s.category, split: false };
  if (s.kind === 'transfer') return { action: 'transfer', ruleName: null, accountName: s.account };
  return null;
}

function seedLine(f: FeedTxn): MockLine {
  const candidates: MatchCandidate[] =
    f.suggestion.kind === 'match'
      ? f.suggestion.candidates.map((c) => ({
          referenceType: c.label.startsWith('Bill') ? 'Bill' : 'SaleInvoice',
          referenceId: c.id,
          label: c.label,
          date: c.date,
          amount: c.amount,
          perfect: c.amount === Math.abs(f.amount),
        }))
      : [];
  const result: FeedResult | null =
    f.status === 'categorized'
      ? {
          type: 'posting',
          kind: f.amount < 0 ? 'expense' : 'deposit',
          ruleName: null,
          lines: [
            {
              accountId: '',
              accountName: f.suggestion.kind === 'category' ? f.suggestion.category : 'Uncategorized',
              amount: Math.abs(f.amount),
            },
          ],
        }
      : null;
  return {
    id: f.id,
    accountId: ACCOUNT_ID[f.accountId] ?? f.accountId,
    date: f.date,
    description: f.description,
    payee: f.payee ?? null,
    referenceNo: null,
    amount: f.amount,
    status: f.status,
    suggestion: suggestionOf(f),
    result,
    candidates,
  };
}

const SEED_RULES: BankRule[] = [
  {
    id: 'r1',
    name: 'Fuel stations',
    order: 1,
    accountId: null,
    direction: 'out',
    conditionsType: 'or',
    conditions: [{ field: 'description', comparator: 'contains', value: 'FUEL' }],
    assignAccountId: 'exp4',
    memo: '',
    action: 'assign',
    autoAdd: false,
    payeeId: null,
    classId: null,
    locationId: null,
    splitMode: 'none',
    splits: [],
  },
  {
    id: 'r2',
    name: 'Bank fees',
    order: 2,
    accountId: 'ba1',
    direction: 'out',
    conditionsType: 'and',
    conditions: [{ field: 'description', comparator: 'contains', value: 'FEE' }],
    assignAccountId: 'exp2',
    memo: 'Monthly fee',
    action: 'assign',
    autoAdd: true,
    payeeId: null,
    classId: null,
    locationId: null,
    splitMode: 'none',
    splits: [],
  },
];

function seed(): State {
  return {
    lines: FEED.map(seedLine),
    rules: structuredClone(SEED_RULES),
    recs: [
      {
        id: 'rec1',
        accountId: 'ba1',
        status: 'reconciled',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        beginningBalance: 3_200_000,
        endingBalance: 3_950_000,
        clearedBalance: 3_950_000,
        difference: 0,
        reconciledAt: '2026-11-04T10:00:00Z',
        transactionsCount: 18,
        checked: [],
      },
    ],
    nextId: 1,
  };
}

let state: State = seed();

/** Test helper: reset the in-memory banking state. */
export function resetMockBanking(): void {
  state = seed();
}

function line(id: string): MockLine {
  const l = state.lines.find((x) => x.id === id);
  if (!l) throw new Error('Bank transaction not found.');
  return l;
}

function settle(l: MockLine, result: FeedResult) {
  if (l.status !== 'review') throw new Error('This transaction is no longer for review.');
  l.status = 'categorized';
  l.result = result;
}

/** Name of any sample account (category, bank or card), as the editor's lists show it. */
function accountName(id: string): string | null {
  return ACCOUNTS.find((a) => a.id === id)?.name ?? account(id)?.name ?? null;
}

function account(id: string): { name: string; accountType: string; booksBalance: number } | null {
  const card = BANK_ACCOUNTS.find((a) => (ACCOUNT_ID[a.id] ?? a.id) === id);
  if (!card) return null;
  return {
    name: card.name,
    accountType: card.kind === 'credit_card' ? 'credit-card' : 'bank',
    booksBalance: card.booksBalance,
  };
}

/** Register rows for reconcile: one per categorized feed line on the account inside the period. */
function registerRows(rec: MockRec): ReconcileRow[] {
  return state.lines
    .filter(
      (l) =>
        l.accountId === rec.accountId &&
        l.status === 'categorized' &&
        l.date >= rec.startDate &&
        l.date <= rec.endDate,
    )
    .map((l, index) => {
      const key = `BankFeed:${l.id}:0`;
      return {
        referenceType: 'BankFeed',
        referenceId: l.id,
        index: 0,
        accountTransactionId: null,
        key,
        date: l.date,
        type: l.amount < 0 ? 'Expense' : 'Deposit',
        refNo: String(index + 1),
        memo: l.payee ?? l.description,
        payee: null,
        payment: l.amount < 0 ? -l.amount : 0,
        deposit: l.amount > 0 ? l.amount : 0,
        checked: rec.checked.includes(key),
        fromFeed: true,
      };
    });
}

/** What a row adds to the statement balance: money held on a bank account, the amount owed on a card. */
function movement(accountId: string, r: ReconcileRow): number {
  return account(accountId)?.accountType === 'credit-card' ? r.payment - r.deposit : r.deposit - r.payment;
}

function cleared(rec: MockRec, keys: string[]): number {
  return registerRows(rec)
    .filter((r) => keys.includes(r.key))
    .reduce((sum, r) => sum + movement(rec.accountId, r), rec.beginningBalance);
}

const keyOf = (k: ReconcileRowKey) => `${k.referenceType}:${k.referenceId}:${k.index}`;

/** A tiny statement reader for the demo: OFX `<STMTTRN>` blocks, or a CSV with a header row. */
function parseStatement(input: ImportInput): {
  format: 'ofx' | 'csv';
  columns: string[];
  sample: Record<string, string>[];
  rows: { date: string; description: string; amount: number }[];
  statementBalance: number | null;
} {
  const text = input.content;
  if (/<OFX/i.test(text)) {
    const rows = [...text.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi)].map(
      (m) => {
        const tag = (name: string) =>
          new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(m[1] ?? '')?.[1]?.trim() ?? '';
        const d = tag('DTPOSTED');
        return {
          date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
          description: tag('NAME') || tag('MEMO'),
          amount: Math.round(Number(tag('TRNAMT')) * 100),
        };
      },
    );
    const bal = /<LEDGERBAL>[\s\S]*?<BALAMT>([^<\r\n]*)/i.exec(text)?.[1];
    return {
      format: 'ofx',
      columns: [],
      sample: [],
      rows,
      statementBalance: bal ? Math.round(Number(bal) * 100) : null,
    };
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const columns = (lines[0] ?? '').split(',').map((c) => c.trim());
  const records = lines.slice(1).map((l) => {
    const cells = l.split(',');
    return Object.fromEntries(columns.map((c, i) => [c, (cells[i] ?? '').trim()]));
  });
  const m = input.csv;
  const rows = m
    ? records.map((r) => {
        const raw =
          m.amountMode === 'single'
            ? Number(r[m.amountColumn ?? ''] || 0)
            : Number(r[m.creditColumn ?? ''] || 0) - Number(r[m.debitColumn ?? ''] || 0);
        const v = m.negate ? -raw : raw;
        const d = r[m.dateColumn] ?? '';
        const p = d.split(/[/-]/);
        const iso =
          m.dateFormat === 'YYYY-MM-DD'
            ? d
            : m.dateFormat.startsWith('DD')
              ? `${p[2]?.length === 2 ? `20${p[2]}` : p[2]}-${p[1]?.padStart(2, '0')}-${p[0]?.padStart(2, '0')}`
              : `${p[2]?.length === 2 ? `20${p[2]}` : p[2]}-${p[0]?.padStart(2, '0')}-${p[1]?.padStart(2, '0')}`;
        return { date: iso, description: r[m.descriptionColumn] ?? '', amount: Math.round(v * 100) };
      })
    : [];
  return { format: 'csv', columns, sample: records.slice(0, 5), rows, statementBalance: null };
}

function isDuplicate(accountId: string, r: { date: string; description: string; amount: number }) {
  return state.lines.some(
    (l) =>
      l.accountId === accountId &&
      l.date === r.date &&
      l.amount === r.amount &&
      l.description === r.description,
  );
}

export const mockBanking: BankingSource = {
  providers: async () =>
    latency([
      { id: 'file', label: 'Upload from file', kind: 'file', enabled: true, note: null },
      {
        id: 'plaid',
        label: 'Connect a bank (live feed)',
        kind: 'aggregator',
        enabled: false,
        note: 'Live bank connections need an operator account. Upload a file for now.',
      },
    ]),

  accounts: async () =>
    latency(
      BANK_ACCOUNTS.map<FeedAccount>((a) => {
        const id = ACCOUNT_ID[a.id] ?? a.id;
        return {
          id,
          name: a.name,
          accountType: a.kind === 'credit_card' ? 'credit-card' : 'bank',
          booksBalance: a.booksBalance,
          bankBalance: a.bankBalance,
          bankBalanceDate: '2026-12-10',
          toReview: state.lines.filter((l) => l.accountId === id && l.status === 'review').length,
          lastImportAt: '2026-12-10T09:00:00Z',
        };
      }),
    ),

  transactions: async (accountId: string, status: FeedStatus) =>
    latency(
      state.lines
        .filter((l) => l.accountId === accountId && l.status === status)
        .map(({ accountId: _a, candidates: _c, ...rest }) => rest),
    ),

  matches: async (lineId: string) => latency(line(lineId).candidates),

  add: async (lineId, input) => {
    const l = line(lineId);
    const parts = input.lines?.length
      ? input.lines
      : [{ accountId: input.accountId ?? '', amount: Math.abs(l.amount) }];
    const total = parts.reduce((s, p) => s + p.amount, 0);
    if (total !== Math.abs(l.amount)) throw new Error('The split lines must add up to the bank amount.');
    if (parts.some((p) => !p.accountId)) throw new Error('Choose a category.');
    settle(l, {
      type: 'posting',
      kind: l.amount < 0 ? 'expense' : 'deposit',
      ruleName: null,
      lines: parts.map((p) => ({
        accountId: p.accountId,
        accountName: accountName(p.accountId),
        amount: p.amount,
      })),
    });
    const payee = input.payeeId ? VENDORS.find((v) => v.id === input.payeeId)?.displayName : null;
    if (payee) l.payee = payee;
    return latency(undefined);
  },

  transfer: async (lineId, accountId) => {
    const l = line(lineId);
    if (accountId === l.accountId) throw new Error('Choose a different account.');
    settle(l, {
      type: 'posting',
      kind: 'transfer',
      ruleName: null,
      lines: [{ accountId, accountName: accountName(accountId), amount: Math.abs(l.amount) }],
    });
    return latency(undefined);
  },

  match: async (lineId, matches) => {
    const l = line(lineId);
    if (!matches.length) throw new Error('Pick at least one record.');
    const labelOf = (m: { referenceType: string; referenceId: string }) =>
      l.candidates.find((c) => c.referenceType === m.referenceType && c.referenceId === m.referenceId)
        ?.label ?? null;
    settle(l, {
      type: 'match',
      matches: matches.map((m) => ({
        referenceType: m.referenceType,
        referenceId: m.referenceId,
        label: labelOf(m),
      })),
    });
    return latency(undefined);
  },

  exclude: async (lineIds) => {
    for (const id of lineIds) {
      const l = line(id);
      if (l.status === 'review') l.status = 'excluded';
    }
    return latency(undefined);
  },

  undo: async (lineId) => {
    const l = line(lineId);
    l.status = 'review';
    l.result = null;
    return latency(undefined);
  },

  accept: async (lineIds) => {
    let accepted = 0;
    let failed = 0;
    for (const id of lineIds) {
      const l = line(id);
      const s = l.suggestion;
      const name = s && s.action !== 'exclude' ? s.accountName : null;
      if (l.status !== 'review' || !s) {
        failed += 1;
        continue;
      }
      if (s.action === 'exclude') l.status = 'excluded';
      else
        settle(l, {
          type: 'posting',
          kind: s.action === 'transfer' ? 'transfer' : l.amount < 0 ? 'expense' : 'deposit',
          ruleName: s.ruleName,
          lines: [
            { accountId: CATEGORY_ID[name ?? ''] ?? '', accountName: name, amount: Math.abs(l.amount) },
          ],
        });
      accepted += 1;
    }
    return latency({ accepted, failed });
  },

  preview: async (input) => {
    const p = parseStatement(input);
    const rows = p.rows.map((r) => ({ ...r, duplicate: isDuplicate(input.accountId, r) }));
    const out: ImportPreview = {
      format: p.format,
      columns: p.columns,
      sample: p.sample,
      needsMapping: p.format === 'csv' && !input.csv,
      total: rows.length,
      duplicates: rows.filter((r) => r.duplicate).length,
      statementBalance: p.statementBalance,
      rows,
    };
    return latency(out);
  },

  importFile: async (input) => {
    const p = parseStatement(input);
    let imported = 0;
    let duplicates = 0;
    for (const r of p.rows) {
      if (isDuplicate(input.accountId, r)) {
        duplicates += 1;
        continue;
      }
      state.nextId += 1;
      state.lines.unshift({
        id: `imp${state.nextId}`,
        accountId: input.accountId,
        date: r.date,
        description: r.description,
        payee: null,
        referenceNo: null,
        amount: r.amount,
        status: 'review',
        suggestion: null,
        result: null,
        candidates: [],
      });
      imported += 1;
    }
    return latency({ imported, duplicates, autoAdded: 0, autoExcluded: 0 });
  },

  rules: async () => latency([...state.rules].sort((a, b) => a.order - b.order)),

  saveRule: async (ruleId, input: RuleInput) => {
    if (!input.name.trim()) throw new Error('Give the rule a name.');
    if (ruleId) {
      state.rules = state.rules.map((r) => (r.id === ruleId ? { ...r, ...input } : r));
      return latency(ruleId);
    }
    state.nextId += 1;
    const id = `r${state.nextId + 100}`;
    state.rules.push({ ...input, id, order: state.rules.length + 1 });
    return latency(id);
  },

  deleteRule: async (ruleId) => {
    state.rules = state.rules.filter((r) => r.id !== ruleId);
    return latency(undefined);
  },

  testRule: async (input) => {
    const hit = (l: MockLine) => {
      if (input.accountId && l.accountId !== input.accountId) return false;
      if ((input.direction === 'in') !== l.amount > 0) return false;
      const tests = input.conditions.map((c) => {
        const v = c.field === 'amount' ? String(Math.abs(l.amount) / 100) : (l[c.field] ?? '');
        if (c.comparator === 'contains') return v.toLowerCase().includes(c.value.toLowerCase());
        if (c.comparator === 'not_contains') return !v.toLowerCase().includes(c.value.toLowerCase());
        if (c.comparator === 'equals') return v.toLowerCase() === c.value.toLowerCase();
        if (c.comparator === 'bigger') return Number(v) > Number(c.value);
        return Number(v) < Number(c.value);
      });
      return input.conditionsType === 'and' ? tests.every(Boolean) : tests.some(Boolean);
    };
    return latency(state.lines.filter((l) => l.status === 'review' && hit(l)).length);
  },

  reconciliations: async (accountId) => {
    const list = state.recs.filter((r) => r.accountId === accountId);
    const done = list
      .filter((r) => r.status === 'reconciled')
      .sort((a, b) => (a.endDate < b.endDate ? 1 : -1));
    const last = done[0];
    const open = list.find((r) => r.status === 'in_progress');
    const acct = account(accountId);
    return latency({
      list: list.map(({ checked: _c, ...r }) => r),
      meta: {
        accountType: acct?.accountType ?? 'bank',
        beginningBalance: last?.endingBalance ?? 0,
        suggestedStartDate: last ? nextDay(last.endDate) : '2026-11-01',
        suggestedEndDate: '2026-11-30',
        lastReconciledEndDate: last?.endDate ?? null,
        inProgressId: open?.id ?? null,
        isSupported: !!acct,
        unsupportedReason: acct ? null : 'Only bank and credit card accounts can be reconciled.',
      },
    });
  },

  startReconciliation: async (input) => {
    if (state.recs.some((r) => r.accountId === input.accountId && r.status === 'in_progress'))
      throw new Error('Finish the reconciliation in progress first.');
    const last = state.recs
      .filter((r) => r.accountId === input.accountId && r.status === 'reconciled')
      .sort((a, b) => (a.endDate < b.endDate ? 1 : -1))[0];
    state.nextId += 1;
    const id = `rec${state.nextId + 100}`;
    const begin = last?.endingBalance ?? 0;
    state.recs.push({
      id,
      accountId: input.accountId,
      status: 'in_progress',
      startDate: input.startDate,
      endDate: input.endDate,
      beginningBalance: begin,
      endingBalance: input.endingBalance,
      clearedBalance: begin,
      difference: input.endingBalance - begin,
      reconciledAt: null,
      transactionsCount: 0,
      checked: [],
    });
    return latency(id);
  },

  reconciliation: async (recId) => {
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec) throw new Error('Reconciliation not found.');
    const { checked: _c, ...summary } = rec;
    const latest = state.recs
      .filter((r) => r.accountId === rec.accountId && r.status !== 'voided')
      .sort((a, b) => (a.endDate < b.endDate ? 1 : -1))[0];
    const out: ReconciliationDetail = {
      summary,
      accountName: account(rec.accountId)?.name ?? '',
      accountType: account(rec.accountId)?.accountType ?? 'bank',
      rows: registerRows(rec),
      canUndo: rec.status === 'reconciled' && latest?.id === rec.id,
      isLatest: latest?.id === rec.id,
    };
    return latency(out);
  },

  saveReconciliation: async (recId, keys, endingBalance) => {
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec || rec.status !== 'in_progress') throw new Error('This reconciliation is not in progress.');
    rec.checked = keys.map(keyOf);
    rec.endingBalance = endingBalance;
    rec.clearedBalance = cleared(rec, rec.checked);
    rec.difference = endingBalance - rec.clearedBalance;
    rec.transactionsCount = rec.checked.length;
    return latency(undefined);
  },

  finishReconciliation: async (recId, keys, endingBalance, displayedIds) => {
    await mockBanking.saveReconciliation(recId, keys, endingBalance, displayedIds);
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec) throw new Error('Reconciliation not found.');
    if (rec.difference !== 0) throw new Error('The difference must be 0.00 to finish.');
    rec.status = 'reconciled';
    rec.reconciledAt = new Date().toISOString();
    return latency(undefined);
  },

  undoReconciliation: async (recId) => {
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec) throw new Error('Reconciliation not found.');
    rec.status = 'voided';
    return latency(undefined);
  },

  addAdjustments: async (recId, input) => {
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec || rec.status !== 'in_progress') throw new Error('This reconciliation is not in progress.');
    for (const [amount, sign, label] of [
      [input.serviceCharge, -1, 'SERVICE CHARGE'],
      [input.interestEarned, 1, 'INTEREST EARNED'],
    ] as const) {
      if (amount <= 0) continue;
      state.nextId += 1;
      state.lines.push({
        id: `adj${state.nextId}`,
        accountId: rec.accountId,
        date: input.date,
        description: label,
        payee: null,
        referenceNo: null,
        amount: sign * amount,
        status: 'categorized',
        suggestion: null,
        result: {
          type: 'posting',
          kind: sign < 0 ? 'service_charge' : 'interest_earned',
          ruleName: null,
          lines: [],
        },
        candidates: [],
      });
    }
    return latency(undefined);
  },

  report: async (recId) => {
    const rec = state.recs.find((r) => r.id === recId);
    if (!rec) throw new Error('Reconciliation not found.');
    const rows = registerRows(rec);
    const pick = (f: (r: ReconcileRow) => boolean) => rows.filter(f);
    const det = (rs: ReconcileRow[]) =>
      rs.map((r) => ({
        date: r.date,
        type: r.type,
        refNo: r.refNo,
        memo: r.memo,
        amount: movement(rec.accountId, r),
      }));
    const sum = (rs: ReconcileRow[]) => ({
      count: rs.length,
      total: rs.reduce((s, r) => s + movement(rec.accountId, r), 0),
    });
    const pay = pick((r) => r.checked && r.payment > 0);
    const dep = pick((r) => r.checked && r.deposit > 0);
    const unc = pick((r) => !r.checked);
    return latency({
      accountName: account(rec.accountId)?.name ?? '',
      accountType: account(rec.accountId)?.accountType ?? 'bank',
      startDate: rec.startDate,
      endDate: rec.endDate,
      status: rec.status,
      beginningBalance: rec.beginningBalance,
      paymentsCleared: sum(pay),
      depositsCleared: sum(dep),
      clearedBalance: rec.clearedBalance,
      statementEndingBalance: rec.endingBalance,
      difference: rec.difference,
      registerBalance: rec.clearedBalance + sum(unc).total,
      unclearedAsOf: sum(unc),
      unclearedAfter: { count: 0, total: 0 },
      details: {
        paymentsCleared: det(pay),
        depositsCleared: det(dep),
        unclearedAsOf: det(unc),
        unclearedAfter: [],
      },
    });
  },
};

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
