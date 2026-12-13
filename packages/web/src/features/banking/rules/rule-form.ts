/**
 * Bank rule form state, validation and list summaries (C1 Rules). Pure, so it is unit tested without a DOM.
 * Split amounts are integer cents; percentages are compared in hundredths of a percent (no float equality).
 */
import type { BankRule, RuleComparator, RuleCondition, RuleField, RuleInput } from '@/data/banking/types';
import { formatMoney, parseMoney } from '@/lib/money';

export interface SplitRow {
  accountId: string;
  /** Percent text (split by %) or money text (split by amount; blank = the remainder line). */
  value: string;
}

export interface RuleForm {
  name: string;
  direction: 'in' | 'out';
  /** '' = all bank accounts. */
  accountId: string;
  conditionsType: 'and' | 'or';
  conditions: RuleCondition[];
  action: 'assign' | 'exclude';
  assignAccountId: string;
  payeeId: string;
  classId: string;
  locationId: string;
  memo: string;
  splitMode: 'none' | 'percent' | 'amount';
  splits: SplitRow[];
  autoAdd: boolean;
}

export type RuleFormErrors = Partial<Record<'name' | 'conditions' | 'category' | 'splits', string>>;

export const FIELD_LABELS: Record<RuleField, string> = {
  description: 'Description',
  payee: 'Payee',
  amount: 'Amount',
};

export const COMPARATOR_LABELS: Record<RuleComparator, string> = {
  contains: 'Contains',
  not_contains: "Doesn't contain",
  equals: 'Is exactly',
  bigger: 'Is greater than',
  smaller: 'Is less than',
};

/** Text fields compare as text; Amount compares as a number. */
export function comparatorsFor(field: RuleField): RuleComparator[] {
  return field === 'amount' ? ['equals', 'bigger', 'smaller'] : ['contains', 'not_contains', 'equals'];
}

export const blankCondition = (): RuleCondition => ({
  field: 'description',
  comparator: 'contains',
  value: '',
});
export const blankSplit = (): SplitRow => ({ accountId: '', value: '' });

export function blankRuleForm(): RuleForm {
  return {
    name: '',
    direction: 'out',
    accountId: '',
    conditionsType: 'and',
    conditions: [blankCondition()],
    action: 'assign',
    assignAccountId: '',
    payeeId: '',
    classId: '',
    locationId: '',
    memo: '',
    splitMode: 'none',
    splits: [blankSplit(), blankSplit()],
    autoAdd: false,
  };
}

const centsText = (c: number) => formatMoney(c).replace(/,/g, '');

export function ruleToForm(r: BankRule): RuleForm {
  return {
    name: r.name,
    direction: r.direction,
    accountId: r.accountId ?? '',
    conditionsType: r.conditionsType,
    conditions: r.conditions.length ? r.conditions.map((c) => ({ ...c })) : [blankCondition()],
    action: r.action,
    assignAccountId: r.assignAccountId ?? '',
    payeeId: r.payeeId ?? '',
    classId: r.classId ?? '',
    locationId: r.locationId ?? '',
    memo: r.memo,
    splitMode: r.splitMode,
    splits: r.splits.length
      ? r.splits.map((s) => ({
          accountId: s.accountId,
          value:
            r.splitMode === 'percent'
              ? String(s.percent ?? '')
              : s.amount === null
                ? ''
                : centsText(s.amount),
        }))
      : [blankSplit(), blankSplit()],
    autoAdd: r.autoAdd,
  };
}

/** Percent text to hundredths of a percent ("33.33" -> 3333); null when not a number in 0..100. */
export function percentHundredths(text: string): number | null {
  const t = text.trim().replace(/%$/, '');
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(t)) return null;
  const [whole = '0', frac = ''] = t.split('.');
  const v = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return v > 10_000 ? null : v;
}

export function validateRule(f: RuleForm): RuleFormErrors {
  const e: RuleFormErrors = {};
  if (!f.name.trim()) e.name = 'Give the rule a name.';
  const filled = f.conditions.filter((c) => c.value.trim());
  if (!filled.length) e.conditions = 'Add at least one condition with a value.';
  else if (
    filled.some((c) => c.field === 'amount' && (parseMoney(c.value) === null || parseMoney(c.value)! < 0))
  )
    e.conditions = 'Amount conditions need a number.';
  if (f.action === 'exclude') return e;
  if (f.splitMode === 'none') {
    if (!f.assignAccountId) e.category = 'Choose a category.';
    return e;
  }
  const rows = f.splits;
  if (rows.length < 2) e.splits = 'A split needs at least two lines.';
  else if (rows.some((r) => !r.accountId)) e.splits = 'Choose a category on every split line.';
  else if (f.splitMode === 'percent') {
    const values = rows.map((r) => percentHundredths(r.value));
    if (values.some((v) => v === null || v === 0)) e.splits = 'Enter a percentage on every split line.';
    else if (values.reduce<number>((s, v) => s + (v ?? 0), 0) !== 10_000)
      e.splits = 'The percentages must add up to 100%.';
  } else {
    const remainders = rows.filter((r) => !r.value.trim()).length;
    const amounts = rows.filter((r) => r.value.trim()).map((r) => parseMoney(r.value));
    if (remainders > 1) e.splits = 'Only one line can take the remaining amount.';
    else if (amounts.some((a) => a === null || a <= 0))
      e.splits = 'Enter a positive amount on each fixed line.';
  }
  return e;
}

export function formToInput(f: RuleForm): RuleInput {
  const split = f.action === 'assign' && f.splitMode !== 'none';
  return {
    name: f.name.trim(),
    accountId: f.accountId || null,
    direction: f.direction,
    conditionsType: f.conditionsType,
    conditions: f.conditions
      .filter((c) => c.value.trim())
      .map((c) => ({ field: c.field, comparator: c.comparator, value: c.value.trim() })),
    assignAccountId: f.action === 'assign' && !split ? f.assignAccountId || null : null,
    memo: f.action === 'assign' ? f.memo : '',
    action: f.action,
    autoAdd: f.autoAdd,
    payeeId: f.action === 'assign' ? f.payeeId || null : null,
    classId: f.action === 'assign' ? f.classId || null : null,
    locationId: f.action === 'assign' ? f.locationId || null : null,
    splitMode: split ? f.splitMode : 'none',
    splits: split
      ? f.splits.map((s) =>
          f.splitMode === 'percent'
            ? { accountId: s.accountId, percent: (percentHundredths(s.value) ?? 0) / 100, amount: null }
            : { accountId: s.accountId, percent: null, amount: s.value.trim() ? parseMoney(s.value) : null },
        )
      : [],
  };
}

export function conditionsSummary(r: Pick<BankRule, 'conditions' | 'conditionsType'>): string {
  return r.conditions
    .map((c) => `${FIELD_LABELS[c.field]} ${COMPARATOR_LABELS[c.comparator].toLowerCase()} "${c.value}"`)
    .join(r.conditionsType === 'and' ? ' and ' : ' or ');
}

export function settingsSummary(
  r: Pick<BankRule, 'action' | 'splitMode' | 'splits' | 'assignAccountId'>,
  accountName: (id: string) => string,
): string {
  if (r.action === 'exclude') return 'Exclude';
  if (r.splitMode !== 'none') return `Split ${r.splits.length} ways`;
  return `Assign: ${r.assignAccountId ? accountName(r.assignAccountId) : '—'}`;
}
