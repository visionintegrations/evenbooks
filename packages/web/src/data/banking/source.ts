/**
 * Banking data seam (C1), kept apart from `data/source.ts` to limit merge conflicts. `bankingDs()` picks the
 * sample-data mock or the engine at call time, exactly like `ds()`.
 */
import { mockBanking } from '@/mocks/banking';
import { isSampleData } from '../source';
import { engineBanking } from './engine';
import type {
  AddInput,
  BankRule,
  FeedAccount,
  FeedLine,
  FeedProvider,
  FeedStatus,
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

export interface BankingSource {
  providers(): Promise<FeedProvider[]>;
  accounts(): Promise<FeedAccount[]>;
  transactions(accountId: string, status: FeedStatus): Promise<FeedLine[]>;
  matches(lineId: string): Promise<MatchCandidate[]>;
  add(lineId: string, input: AddInput): Promise<void>;
  transfer(lineId: string, accountId: string, memo: string): Promise<void>;
  match(lineId: string, matches: { referenceType: string; referenceId: string }[]): Promise<void>;
  exclude(lineIds: string[]): Promise<void>;
  undo(lineId: string): Promise<void>;
  accept(lineIds: string[]): Promise<{ accepted: number; failed: number }>;
  preview(input: ImportInput): Promise<ImportPreview>;
  importFile(input: ImportInput): Promise<ImportResult>;
  rules(): Promise<BankRule[]>;
  saveRule(ruleId: string | null, input: RuleInput): Promise<string>;
  deleteRule(ruleId: string): Promise<void>;
  testRule(input: RuleInput): Promise<number>;
  reconciliations(accountId: string): Promise<{ list: ReconciliationSummary[]; meta: ReconcileMeta }>;
  startReconciliation(input: {
    accountId: string;
    startDate: string;
    endDate: string;
    endingBalance: number;
  }): Promise<string>;
  reconciliation(recId: string): Promise<ReconciliationDetail>;
  /** `displayedIds`: the ledger row ids on the screen, ticked or not. The engine refuses ticks of a screen that is out of date. */
  saveReconciliation(
    recId: string,
    keys: ReconcileRowKey[],
    endingBalance: number,
    displayedIds: string[],
  ): Promise<void>;
  finishReconciliation(
    recId: string,
    keys: ReconcileRowKey[],
    endingBalance: number,
    displayedIds: string[],
  ): Promise<void>;
  undoReconciliation(recId: string): Promise<void>;
  addAdjustments(recId: string, input: ReconcileAdjustmentInput): Promise<void>;
  report(recId: string): Promise<ReconcileReport>;
}

/** The banking source for the current session: sample data for demo sessions, the engine otherwise. */
export function bankingDs(): BankingSource {
  return isSampleData() ? mockBanking : engineBanking;
}
