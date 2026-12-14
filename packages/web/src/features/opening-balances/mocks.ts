/**
 * MOCK DATA LAYER for the opening-balance wizard (demo sessions). In memory, resets on reload. It follows the
 * engine's plan in cents: one line per balance-sheet account, A/R and A/P checked against the sample balances
 * and left out, and the difference on Opening Balance Equity. Invented names only.
 */
import { mockSource } from '@/mocks/api';
import type { Account } from '@/data/types';
import { findObeAccount, isBalanceSheetType, isReceivableOrPayable } from './opening-balances-logic';
import type {
  ExistingOpeningJournal,
  OpeningBalancesInput,
  OpeningBalancesSource,
  OpeningPlanError,
  OpeningPreview,
  OpeningPreviewLine,
} from './types';

const SAMPLE_OBE = { id: 'sample-obe', name: 'Opening Balance Equity' };
const SAMPLE_JOURNAL_ID = 'sample-opening-balance';

let posted: ExistingOpeningJournal | null = null;

/** Test hook: forget the sample opening journal. */
export function resetOpeningBalancesSample() {
  posted = null;
}

const fmt = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

/** Sample "imported open items": the sample A/R or A/P balance, debit positive. */
const importedBalance = (a: Account) =>
  a.accountType === 'accounts-payable' ? -(a.balance ?? 0) : (a.balance ?? 0);

function plan(input: OpeningBalancesInput, accounts: Account[]): OpeningPreview {
  const obe = findObeAccount(accounts) ?? SAMPLE_OBE;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const errors: OpeningPlanError[] = [];
  const warnings: string[] = [];
  const lines: OpeningPreviewLine[] = [];
  const skipped: OpeningPreview['skipped'] = [];
  const seen = new Set<string>();
  let tbMode = false;
  let providedNet = 0;

  input.lines.forEach((l, line) => {
    const a = l.accountId === obe.id ? { ...obe, accountType: 'equity', balance: 0 } : byId.get(l.accountId);
    const fail = (code: string, message: string) => errors.push({ code, message, line });
    if (!a) return fail('ACCOUNT_NOT_FOUND', 'That account was not found.');
    if (!isBalanceSheetType(a.accountType))
      return fail('ACCOUNT_NOT_BALANCE_SHEET', `"${a.name}" is not a balance-sheet account.`);
    if (seen.has(a.id)) return fail('DUPLICATE_ACCOUNT', `"${a.name}" appears twice.`);
    seen.add(a.id);
    const net = l.debit - l.credit;
    providedNet += net;
    if (!net) return;
    if (a.id === obe.id) {
      tbMode = true;
      return;
    }
    if (isReceivableOrPayable(a.accountType)) {
      const imported = importedBalance(a as Account);
      skipped.push({ accountId: a.id, accountName: a.name, provided: net, imported });
      if (imported !== net) {
        const message = `"${a.name}" is ${fmt(net)} here but the open items total ${fmt(imported)}.`;
        if (input.force) warnings.push(message);
        else fail('AR_AP_MISMATCH', message);
      }
      return;
    }
    lines.push({ accountId: a.id, accountName: a.name, debit: l.debit, credit: l.credit });
  });

  if (tbMode && providedNet !== 0)
    errors.push({
      code: 'OPENING_BALANCES_UNBALANCED',
      message: `The trial balance is out by ${fmt(providedNet)}.`,
      line: null,
    });
  if (!lines.length && !errors.length)
    errors.push({
      code: 'NO_OPENING_BALANCES',
      message: 'Enter at least one balance-sheet balance other than A/R, A/P and Opening Balance Equity.',
      line: null,
    });
  const net = lines.reduce((s, l) => s + l.debit - l.credit, 0);
  if (net)
    lines.push({
      accountId: obe.id,
      accountName: obe.name,
      debit: net < 0 ? -net : 0,
      credit: net > 0 ? net : 0,
    });
  return {
    conversionDate: input.conversionDate,
    journalId: posted?.id ?? null,
    tbMode,
    lines,
    totalDebit: lines.reduce((s, l) => s + l.debit, 0),
    totalCredit: lines.reduce((s, l) => s + l.credit, 0),
    openingBalanceEquity: net,
    expectedObeBalance: net,
    skipped,
    conflicts: { count: 0, earliestDate: null, types: [] },
    errors,
    warnings,
  };
}

export const openingBalancesSample: OpeningBalancesSource = {
  async dryRun(input) {
    return plan(input, await mockSource.accounts());
  },
  async post(input) {
    const preview = plan(input, await mockSource.accounts());
    if (preview.errors.length) throw new Error(preview.errors.map((e) => e.message).join(' '));
    const previousJournalId = posted?.id ?? null;
    posted = {
      id: SAMPLE_JOURNAL_ID,
      date: input.conversionDate,
      lines: preview.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })),
    };
    return { ...preview, journalId: SAMPLE_JOURNAL_ID, created: !previousJournalId, previousJournalId };
  },
  closingDate: () => mockSource.closingDate(),
  async journal(id) {
    if (!posted || posted.id !== id) throw new Error('That journal entry no longer exists.');
    return posted;
  },
};
