import { ACCOUNT_TYPES } from '@/constants/accounts';

/**
 * Evenbooks M2: opening-balance journal planning (pure). Amounts are integer cents.
 * See docs/evenbooks/design/m1-csv-import.md, "Accounting entries".
 */

export interface OpeningAccount {
  id: number;
  name: string;
  accountType: string;
  slug?: string | null;
}

export interface OpeningLineInput {
  account: OpeningAccount;
  debitCents: number;
  creditCents: number;
}

export interface OpeningJournalLine {
  accountId: number;
  debitCents: number;
  creditCents: number;
}

export interface OpeningPlanError {
  code: string;
  message: string;
  /** 0-based index into the request lines. */
  line?: number;
}

export interface OpeningPlan {
  errors: OpeningPlanError[];
  warnings: string[];
  /** True when the input included Opening Balance Equity (a full trial balance). */
  tbMode: boolean;
  journalLines: OpeningJournalLine[];
  /** Opening Balance Equity line of the journal: positive = credit, negative = debit. */
  obeCreditCents: number;
  /** A/R and A/P lines left out of the journal (their balances come from the imported open items). */
  skipped: Array<{
    accountId: number;
    providedCents: number;
    ledgerCents: number;
  }>;
}

const TYPE_META = new Map(ACCOUNT_TYPES.map((t) => [t.key, t]));

/** By root type: the engine's own `balanceSheet` flag is false on long-term and non-current liabilities. */
export const isBalanceSheetType = (accountType: string) =>
  ['asset', 'liability', 'equity'].includes(
    TYPE_META.get(accountType)?.rootType as string,
  );

export const isReceivableOrPayable = (accountType: string) =>
  accountType === 'accounts-receivable' || accountType === 'accounts-payable';

export const OPENING_BALANCE_EQUITY_SLUG = 'opening-balance-equity';

const fmt = (cents: number) => (cents / 100).toFixed(2);

/**
 * Builds the opening-balance journal: one line per balance-sheet account given (A/R and A/P excluded
 * after checking them against the ledger), plus an Opening Balance Equity line for the difference.
 * `ledgerBalances` holds each A/R or A/P account's ledger balance (debit positive) as of the conversion date.
 */
export function planOpeningBalance(input: {
  lines: OpeningLineInput[];
  obeAccount: OpeningAccount;
  ledgerBalances: Map<number, number>;
  force?: boolean;
}): OpeningPlan {
  const { obeAccount, ledgerBalances, force } = input;
  const plan: OpeningPlan = {
    errors: [],
    warnings: [],
    tbMode: false,
    journalLines: [],
    obeCreditCents: 0,
    skipped: [],
  };
  const seen = new Set<number>();
  let providedNet = 0;

  input.lines.forEach((l, index) => {
    const { account } = l;
    const debit = l.debitCents || 0;
    const credit = l.creditCents || 0;
    const fail = (code: string, message: string) =>
      plan.errors.push({ code, message, line: index });

    if (!isBalanceSheetType(account.accountType)) {
      return fail(
        'ACCOUNT_NOT_BALANCE_SHEET',
        `"${account.name}" is not a balance-sheet account.`,
      );
    }
    if (debit < 0 || credit < 0) {
      return fail('AMOUNT_INVALID', 'Debit and credit must not be negative.');
    }
    if (debit && credit) {
      return fail('LINE_BOTH_SIDES', 'A line has either a debit or a credit.');
    }
    if (seen.has(account.id)) {
      return fail('DUPLICATE_ACCOUNT', `"${account.name}" appears twice.`);
    }
    seen.add(account.id);
    const net = debit - credit;
    providedNet += net;
    if (!net) return;

    if (account.id === obeAccount.id) {
      plan.tbMode = true;
      return;
    }
    if (isReceivableOrPayable(account.accountType)) {
      const ledger = ledgerBalances.get(account.id) ?? 0;
      plan.skipped.push({
        accountId: account.id,
        providedCents: net,
        ledgerCents: ledger,
      });
      if (ledger !== net) {
        const message = `"${account.name}" is ${fmt(Math.abs(net))} in the trial balance but the imported open items total ${fmt(Math.abs(ledger))}.`;
        if (force) plan.warnings.push(message);
        else fail('AR_AP_MISMATCH', message);
      }
      return;
    }
    plan.journalLines.push({
      accountId: account.id,
      debitCents: debit,
      creditCents: credit,
    });
  });

  if (plan.tbMode && providedNet !== 0) {
    plan.errors.push({
      code: 'OPENING_BALANCES_UNBALANCED',
      message: `The trial balance is out by ${fmt(Math.abs(providedNet))} (debits ${providedNet > 0 ? 'exceed' : 'are less than'} credits).`,
    });
  }
  const journalNet = plan.journalLines.reduce(
    (s, l) => s + l.debitCents - l.creditCents,
    0,
  );
  if (!plan.journalLines.length && !plan.errors.length) {
    plan.errors.push({
      code: 'NO_OPENING_BALANCES',
      message:
        'Enter at least one balance-sheet account balance other than A/R, A/P and Opening Balance Equity.',
    });
  }
  plan.obeCreditCents = journalNet;
  if (journalNet) {
    plan.journalLines.push({
      accountId: obeAccount.id,
      debitCents: journalNet < 0 ? -journalNet : 0,
      creditCents: journalNet > 0 ? journalNet : 0,
    });
  }
  return plan;
}
