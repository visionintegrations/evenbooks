/** Condition rows and split rows of the bank rule form. */
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import type { RuleCondition, RuleField } from '@/data/banking/types';
import { FieldError } from '@/features/expenses/purchase-form';
import {
  blankCondition,
  blankSplit,
  COMPARATOR_LABELS,
  comparatorsFor,
  FIELD_LABELS,
  type SplitRow,
} from './rule-form';

export interface AccountChoice {
  id: string;
  label: string;
  transfer: boolean;
}

/** Category select: income/expense categories, then bank accounts to record a transfer to. */
export function CategorySelect({
  id,
  label,
  value,
  choices,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  value: string;
  choices: AccountChoice[];
  onChange: (v: string) => void;
  invalid?: boolean;
}) {
  return (
    <Select
      id={id}
      aria-label={label}
      value={value}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Select a category</option>
      <optgroup label="Categories">
        {choices
          .filter((c) => !c.transfer)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
      </optgroup>
      <optgroup label="Transfer to">
        {choices
          .filter((c) => c.transfer)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
      </optgroup>
    </Select>
  );
}

export function ConditionRows({
  rows,
  onChange,
  error,
}: {
  rows: RuleCondition[];
  onChange: (rows: RuleCondition[]) => void;
  error?: string;
}) {
  const set = (i: number, patch: Partial<RuleCondition>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.map((c, i) => (
        <div key={i} className="grid grid-cols-[130px_150px_1fr_32px] items-center gap-2">
          <Select
            aria-label={`Condition ${i + 1} field`}
            value={c.field}
            onChange={(e) => {
              const field = e.target.value as RuleField;
              const ok = comparatorsFor(field).includes(c.comparator);
              set(i, { field, comparator: ok ? c.comparator : comparatorsFor(field)[0]! });
            }}
          >
            {(Object.keys(FIELD_LABELS) as RuleField[]).map((f) => (
              <option key={f} value={f}>
                {FIELD_LABELS[f]}
              </option>
            ))}
          </Select>
          <Select
            aria-label={`Condition ${i + 1} comparison`}
            value={c.comparator}
            onChange={(e) => set(i, { comparator: e.target.value as RuleCondition['comparator'] })}
          >
            {comparatorsFor(c.field).map((k) => (
              <option key={k} value={k}>
                {COMPARATOR_LABELS[k]}
              </option>
            ))}
          </Select>
          <Input
            aria-label={`Condition ${i + 1} value`}
            inputMode={c.field === 'amount' ? 'decimal' : undefined}
            value={c.value}
            aria-invalid={Boolean(error && !c.value.trim()) || undefined}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove condition ${i + 1}`}
            disabled={rows.length === 1}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      <FieldError>{error}</FieldError>
      <Button size="sm" variant="ghost" onClick={() => onChange([...rows, blankCondition()])}>
        <Plus /> Add a condition
      </Button>
    </div>
  );
}

export function SplitRows({
  mode,
  rows,
  choices,
  onChange,
  error,
}: {
  mode: 'percent' | 'amount';
  rows: SplitRow[];
  choices: AccountChoice[];
  onChange: (rows: SplitRow[]) => void;
  error?: string;
}) {
  const set = (i: number, patch: Partial<SplitRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[110px_1fr_32px] items-center gap-2">
          <Input
            aria-label={mode === 'percent' ? `Split ${i + 1} percentage` : `Split ${i + 1} amount`}
            inputMode="decimal"
            placeholder={mode === 'percent' ? '%' : 'Remainder'}
            value={r.value}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <CategorySelect
            id={`rule-split-${i}`}
            label={`Split ${i + 1} category`}
            value={r.accountId}
            choices={choices}
            onChange={(accountId) => set(i, { accountId })}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove split ${i + 1}`}
            disabled={rows.length <= 2}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
      {mode === 'amount' ? (
        <p className="text-xs text-muted">Leave one amount blank to give that line whatever is left.</p>
      ) : null}
      <FieldError>{error}</FieldError>
      <Button size="sm" variant="ghost" onClick={() => onChange([...rows, blankSplit()])}>
        <Plus /> Add a split line
      </Button>
    </div>
  );
}
