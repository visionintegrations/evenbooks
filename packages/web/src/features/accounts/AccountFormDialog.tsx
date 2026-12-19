import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { ACCOUNT_GROUPS, accountTree, parentChoices } from '@/lib/accounts';
import {
  accountToForm,
  changeAccountType,
  defaultDetailType,
  detailTypesFor,
  emptyAccount,
  toAccountInput,
  validateAccount,
  type AccountFormValues,
} from './account-schema';
import { CurrencyField } from '@/features/currencies/CurrencyField';
import { accountTakesCurrency } from '@/features/currencies/fx-model';

/** New / edit account (spec 4.4 account form). `account` null = new. */
export function AccountFormDialog({
  open,
  onOpenChange,
  account,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: Account | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent title={account ? 'Edit account' : 'New account'} className="w-[min(760px,94vw)]">
          <AccountForm key={account?.id ?? 'new'} account={account} onDone={() => onOpenChange(false)} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function AccountForm({ account, onDone }: { account: Account | null; onDone: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const { data: accounts = [] } = useQuery(q.accounts());
  const { data: types = [] } = useQuery(q.accountTypes());
  const detailTypes = useQuery(q.detailTypes());
  // G27: Settings → Advanced → Enable account numbers makes the number required (the engine checks it too).
  const numbersRequired = useQuery(q.preferences()).data?.accountNumbersRequired ?? false;
  const catalogue = detailTypes.data ?? null;
  const home = useQuery(q.baseCurrency()).data ?? '';
  const [v, setV] = useState<AccountFormValues>(() => {
    const base = account ? accountToForm(account) : emptyAccount();
    return catalogue && !base.detailType
      ? { ...base, detailType: defaultDetailType(catalogue, base.accountType) }
      : base;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<AccountFormValues>) => setV((cur) => ({ ...cur, ...patch }));

  // The engine fills a default detail type when the catalogue loads after the form opened.
  const detailType = v.detailType || (catalogue ? defaultDetailType(catalogue, v.accountType) : '');
  const allowedDetail = catalogue ? detailTypesFor(catalogue, v.accountType) : [];
  const chosenDetail = allowedDetail.find((d) => d.key === detailType);
  const parents = accountTree(parentChoices(accounts, v.accountType, account?.id ?? null), accounts);
  const typeLabel = (key: string) => types.find((t) => t.key === key)?.label ?? key;

  const onType = (accountType: string) =>
    setV((cur) =>
      changeAccountType(
        cur,
        accountType,
        parentChoices(accounts, accountType, account?.id ?? null).map((a) => a.id),
        catalogue ? defaultDetailType(catalogue, accountType) : '',
      ),
    );

  const save = async () => {
    setServerError(null);
    const errs = validateAccount(v, { numbersRequired });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      await ds().saveAccount(account?.id ?? null, toAccountInput({ ...v, detailType }, home));
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      toast(
        `Account “${v.name.trim()}” saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      onDone();
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      aria-label={account ? 'Edit account' : 'New account'}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_240px]">
        <div className="space-y-3">
          <div>
            <Label htmlFor="acc-name">Account name</Label>
            <Input
              id="acc-name"
              value={v.name}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => set({ name: e.target.value })}
            />
            {errors.name ? <p className="mt-1 text-xs text-danger">{errors.name}</p> : null}
          </div>
          <div className="w-40">
            <Label htmlFor="acc-code">Account number{numbersRequired ? ' (required)' : ''}</Label>
            <Input
              id="acc-code"
              value={v.code}
              aria-invalid={Boolean(errors.code)}
              onChange={(e) => set({ code: e.target.value })}
            />
            {errors.code ? <p className="mt-1 text-xs text-danger">{errors.code}</p> : null}
          </div>
          <div>
            <Label htmlFor="acc-type">Account type</Label>
            <Select
              id="acc-type"
              value={v.accountType}
              disabled={Boolean(account)}
              aria-invalid={Boolean(errors.accountType)}
              onChange={(e) => onType(e.target.value)}
            >
              {ACCOUNT_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.types.map((t) => (
                    <option key={t} value={t}>
                      {g.types.length > 1 ? `${g.label}: ${typeLabel(t)}` : g.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
            {account ? (
              <p className="mt-1 text-xs text-muted">An account’s type can’t change after it’s created.</p>
            ) : null}
            {errors.accountType ? <p className="mt-1 text-xs text-danger">{errors.accountType}</p> : null}
          </div>
          {catalogue ? (
            <div>
              <Label htmlFor="acc-detail">Detail type</Label>
              <Select
                id="acc-detail"
                value={detailType}
                aria-invalid={Boolean(errors.detailType)}
                onChange={(e) => set({ detailType: e.target.value })}
              >
                {allowedDetail.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </Select>
              {errors.detailType ? <p className="mt-1 text-xs text-danger">{errors.detailType}</p> : null}
            </div>
          ) : null}
          {/* M8-FX: cash, bank and credit card accounts can hold another currency; fixed once saved. */}
          {accountTakesCurrency(v.accountType) ? (
            <CurrencyField
              id="acc-currency"
              value={v.currency || home}
              onChange={(code) => set({ currency: code })}
              locked={Boolean(account)}
              lockedNote="An account’s currency is fixed once the account is saved."
              error={errors.currency}
            />
          ) : null}
          <div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={v.isSub}
                onCheckedChange={(c) => set({ isSub: c === true, parentId: c === true ? v.parentId : '' })}
                aria-label="Nest under a parent account"
              />
              Nest under a parent account
            </label>
            {v.isSub ? (
              <div className="mt-2">
                <Label htmlFor="acc-parent">Parent account</Label>
                <Select
                  id="acc-parent"
                  value={v.parentId}
                  aria-invalid={Boolean(errors.parentId)}
                  onChange={(e) => set({ parentId: e.target.value })}
                >
                  <option value="">Choose a parent account</option>
                  {parents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
                </Select>
                {errors.parentId ? <p className="mt-1 text-xs text-danger">{errors.parentId}</p> : null}
                {parents.length === 0 ? (
                  <p className="mt-1 text-xs text-muted">No other active accounts have this account type.</p>
                ) : null}
              </div>
            ) : null}
          </div>
          <div>
            <Label htmlFor="acc-desc">Description</Label>
            <Textarea
              id="acc-desc"
              rows={2}
              value={v.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </div>
        </div>
        <aside className="rounded-md border border-border bg-surface-2 p-3 text-sm" aria-live="polite">
          {chosenDetail ? (
            <>
              <p className="font-medium">{chosenDetail.label}</p>
              <p className="mt-1 text-muted">{chosenDetail.description}</p>
            </>
          ) : (
            <p className="text-muted">
              {catalogue
                ? 'Choose a detail type to see what it’s for.'
                : 'Detail types appear here when the server supports them.'}
            </p>
          )}
        </aside>
      </div>
      <div className="mt-4">
        <FormAlert>{serverError}</FormAlert>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}
