/** Pieces shared by the Expense, Check and Bill forms: reference data, header fields and the footer bar. */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { q } from '@/data/queries';
import type { ComboOption } from '@/components/ui/combobox';
import { accountTree, accountTypeLabel, EXPENSE_CATEGORY_TYPES } from '@/lib/accounts';
import { applyDateKey } from '@/lib/dates';
import type { BillableColumn, ClassColumn } from './PurchaseGrids';

/**
 * Accounts, dimensions and the category picker options every purchase form needs, plus the customer options for
 * the M7-3b Billable / Customer columns (null while billable is off or loading).
 */
export function usePurchaseRefs() {
  const accounts = useQuery(q.accounts());
  const dims = useQuery(q.dimensions());
  const billableSettings = useQuery(q.billableSettings());
  const billableOn = Boolean(billableSettings.data?.enabled);
  const customers = useQuery({ ...q.customers(), enabled: billableOn });
  const billableColumn = useMemo<BillableColumn>(
    () =>
      billableOn && customers.data
        ? customers.data.map((c) => ({ value: c.id, label: c.displayName }))
        : null,
    [billableOn, customers.data],
  );
  const categoryOptions = useMemo<ComboOption[]>(
    () =>
      accountTree(
        (accounts.data ?? []).filter((a) => a.active && EXPENSE_CATEGORY_TYPES.includes(a.accountType)),
        accounts.data ?? [],
      ).map((a) => ({ value: a.id, label: a.fullName, sub: accountTypeLabel(a.accountType) })),
    [accounts.data],
  );
  const classColumn: ClassColumn =
    dims.data?.classes.enabled && !dims.data.classes.perTransaction ? dims.data.classes.options : null;
  return { accounts, dims, categoryOptions, classColumn, billableColumn };
}

export function DateField({
  id,
  value,
  onChange,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid?: boolean;
}) {
  return (
    <Input
      id={id}
      type="date"
      value={value}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        const next = applyDateKey(value, e.key);
        if (next) {
          e.preventDefault();
          onChange(next);
        }
      }}
    />
  );
}

export function FieldError({ children }: { children?: string }) {
  return children ? <p className="mt-1 text-xs text-danger">{children}</p> : null;
}

/** Header Location (and a per-transaction Class) select, shown only when A2 tracks it. */
export function DimensionSelect({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: { id: string; name: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function FormTitleBar({
  icon: Icon,
  title,
  sample,
  onClose,
}: {
  icon: LucideIcon;
  title: string;
  sample: boolean;
  onClose: () => void;
}) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
      <Icon className="size-5 text-primary" />
      <h1 className="text-lg font-semibold">{title}</h1>
      {sample ? <Badge tone="warning">Sample data</Badge> : null}
      <button
        type="button"
        className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
        aria-label="Close"
        onClick={onClose}
      >
        <X className="size-5" />
      </button>
    </div>
  );
}

/** Expense-form footer (spec 3.0): Cancel, Clear/Revert · Save and new, Save and close. */
export function PurchaseFooter({
  editing,
  saving,
  onCancel,
  onClear,
  onSaveNew,
  extra,
  primaryLabel,
}: {
  editing: boolean;
  saving: boolean;
  onCancel: () => void;
  onClear: () => void;
  onSaveNew: () => void;
  extra?: React.ReactNode;
  /** Overrides "Save and close" (bill approvals: "Save and submit for approval"). */
  primaryLabel?: string;
}) {
  return (
    <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
      <Button variant="footer" onClick={onCancel}>
        Cancel
      </Button>
      <Button variant="footer" onClick={onClear}>
        {editing ? 'Revert' : 'Clear'}
      </Button>
      {extra}
      <div className="ml-auto flex gap-2">
        <Button variant="footer" onClick={onSaveNew} disabled={saving}>
          Save and new
        </Button>
        <Button variant="footer-primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : (primaryLabel ?? 'Save and close')}
        </Button>
      </div>
    </div>
  );
}
