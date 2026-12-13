/** New / edit bank rule drawer (spec 5.2): conditions, then Assign or Exclude, then Automatically confirm. */
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { invalidateBanking, bq } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { BankRule } from '@/data/banking/types';
import { q } from '@/data/queries';
import type { Dimensions } from '@/data/types';
import { FieldError } from '@/features/expenses/purchase-form';
import { errorMessage } from '@/lib/api/errors';
import { accountTree } from '@/lib/accounts';
import {
  blankRuleForm,
  formToInput,
  ruleToForm,
  validateRule,
  type RuleForm,
  type RuleFormErrors,
} from './rule-form';
import { CategorySelect, ConditionRows, SplitRows, type AccountChoice } from './RuleFormSections';

const TRANSFER_TYPES = ['bank', 'cash', 'credit-card'];

export function RuleFormDialog({
  open,
  rule,
  onOpenChange,
}: {
  open: boolean;
  /** null = new rule. */
  rule: BankRule | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={rule ? 'Edit rule' : 'Create rule'} className="w-[min(680px,96vw)]">
        {open ? (
          <RuleFormBody key={rule?.id ?? 'new'} rule={rule} onDone={() => onOpenChange(false)} />
        ) : null}
      </SheetContent>
    </Dialog>
  );
}

function RuleFormBody({ rule, onDone }: { rule: BankRule | null; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const bankAccounts = useQuery(bq.accounts());
  const accounts = useQuery(q.accounts());
  const vendors = useQuery(q.vendors());
  const dims = useQuery(q.dimensions());
  const [f, setF] = useState<RuleForm>(() => (rule ? ruleToForm(rule) : blankRuleForm()));
  const [errors, setErrors] = useState<RuleFormErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const set = (patch: Partial<RuleForm>) => {
    setF((v) => ({ ...v, ...patch }));
    setTestResult(null);
  };

  const choices = useMemo<AccountChoice[]>(() => {
    const all = accounts.data ?? [];
    return accountTree(
      all.filter((a) => a.active && a.id !== f.accountId),
      all,
    ).map((a) => ({ id: a.id, label: a.fullName, transfer: TRANSFER_TYPES.includes(a.accountType) }));
  }, [accounts.data, f.accountId]);

  if (!bankAccounts.data || !accounts.data) return <Loading />;

  const save = async () => {
    const e = validateRule(f);
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    setServerError(null);
    try {
      await bankingDs().saveRule(rule?.id ?? null, formToInput(f));
      invalidateBanking(qc);
      toast(rule ? 'Rule saved' : `Rule "${f.name.trim()}" created`);
      onDone();
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    const e = validateRule(f);
    if (e.conditions) {
      setErrors({ conditions: e.conditions });
      return;
    }
    try {
      const n = await bankingDs().testRule(formToInput(f));
      setTestResult(`This rule applies to ${n} ${n === 1 ? 'transaction' : 'transactions'} for review.`);
    } catch (err) {
      setTestResult(errorMessage(err));
    }
  };

  const d = dims.data;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      aria-label="Rule"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <div>
          <Label htmlFor="rule-name">Rule name</Label>
          <Input
            id="rule-name"
            value={f.name}
            aria-invalid={Boolean(errors.name) || undefined}
            onChange={(e) => set({ name: e.target.value })}
          />
          <FieldError>{errors.name}</FieldError>
        </div>

        <fieldset>
          <legend className="mb-1 text-[13px] font-medium text-muted">
            Apply this to transactions that are
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <Select
              aria-label="Money in or out"
              value={f.direction}
              onChange={(e) => set({ direction: e.target.value as RuleForm['direction'] })}
            >
              <option value="out">Money out</option>
              <option value="in">Money in</option>
            </Select>
            <Select
              aria-label="Bank account"
              value={f.accountId}
              onChange={(e) => set({ accountId: e.target.value })}
            >
              <option value="">All bank accounts</option>
              {bankAccounts.data.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-1 flex items-center gap-2 text-[13px] font-medium text-muted">
            and include the following:
          </legend>
          <Select
            aria-label="Match all or any conditions"
            className="mb-2 w-48"
            value={f.conditionsType}
            onChange={(e) => set({ conditionsType: e.target.value as RuleForm['conditionsType'] })}
          >
            <option value="and">All</option>
            <option value="or">Any</option>
          </Select>
          <ConditionRows
            rows={f.conditions}
            onChange={(conditions) => set({ conditions })}
            error={errors.conditions}
          />
          <div className="mt-2 flex items-center gap-3">
            <Button size="sm" onClick={() => void test()}>
              Test rule
            </Button>
            <p aria-live="polite" className="text-sm text-muted">
              {testResult}
            </p>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-[13px] font-medium text-muted">Then</legend>
          <div className="flex gap-4 text-sm">
            {(['assign', 'exclude'] as const).map((a) => (
              <label key={a} className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  name="rule-action"
                  checked={f.action === a}
                  onChange={() => set({ action: a })}
                />
                {a === 'assign' ? 'Assign' : 'Exclude'}
              </label>
            ))}
          </div>

          {f.action === 'assign' ? (
            <AssignFields
              f={f}
              set={set}
              errors={errors}
              choices={choices}
              vendors={vendors.data ?? []}
              d={d}
            />
          ) : (
            <p className="text-sm text-muted">Matching transactions move to Excluded and never post.</p>
          )}
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.autoAdd} onChange={(e) => set({ autoAdd: e.target.checked })} />
          Automatically confirm transactions this rule applies to
        </label>

        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

function AssignFields({
  f,
  set,
  errors,
  choices,
  vendors,
  d,
}: {
  f: RuleForm;
  set: (p: Partial<RuleForm>) => void;
  errors: RuleFormErrors;
  choices: AccountChoice[];
  vendors: { id: string; displayName: string }[];
  d: Dimensions | undefined;
}) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="rule-split-mode">Transaction type</Label>
          <Select
            id="rule-split-mode"
            value={f.splitMode}
            onChange={(e) => set({ splitMode: e.target.value as RuleForm['splitMode'] })}
          >
            <option value="none">One category</option>
            <option value="percent">Split by percentage</option>
            <option value="amount">Split by amount</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="rule-payee">Payee</Label>
          <Select id="rule-payee" value={f.payeeId} onChange={(e) => set({ payeeId: e.target.value })}>
            <option value="">—</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.displayName}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {f.splitMode === 'none' ? (
        <div>
          <Label htmlFor="rule-category">Category</Label>
          <CategorySelect
            id="rule-category"
            label="Category"
            value={f.assignAccountId}
            choices={choices}
            invalid={Boolean(errors.category)}
            onChange={(assignAccountId) => set({ assignAccountId })}
          />
          <FieldError>{errors.category}</FieldError>
        </div>
      ) : (
        <SplitRows
          mode={f.splitMode}
          rows={f.splits}
          choices={choices}
          onChange={(splits) => set({ splits })}
          error={errors.splits}
        />
      )}

      <div className="grid grid-cols-2 gap-3">
        {d?.classes.enabled ? (
          <div>
            <Label htmlFor="rule-class">Class</Label>
            <Select id="rule-class" value={f.classId} onChange={(e) => set({ classId: e.target.value })}>
              <option value="">—</option>
              {d.classes.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {d?.locations.enabled ? (
          <div>
            <Label htmlFor="rule-location">{d.locations.label}</Label>
            <Select
              id="rule-location"
              value={f.locationId}
              onChange={(e) => set({ locationId: e.target.value })}
            >
              <option value="">—</option>
              {d.locations.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
      <div>
        <Label htmlFor="rule-memo">Memo</Label>
        <Input id="rule-memo" value={f.memo} onChange={(e) => set({ memo: e.target.value })} />
      </div>
    </div>
  );
}
