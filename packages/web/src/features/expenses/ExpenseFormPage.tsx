import { useEffect, useMemo, useState } from 'react';
import { CustomFieldsBlock, useCustomFieldValues } from '@/features/custom-fields';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Receipt, SquarePen } from 'lucide-react';
import { Combobox } from '@/components/ui/combobox';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PURCHASE_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { ExpenseDetail, ExpenseInput } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { defaultMoneyAccount, rememberAccount } from '@/lib/default-account';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { accountTree, CHECK_PAYMENT_TYPES, EXPENSE_PAYMENT_TYPES } from '@/lib/accounts';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { CategoryGrid } from './PurchaseGrids';
import {
  DateField,
  DimensionSelect,
  FieldError,
  FormTitleBar,
  PurchaseFooter,
  usePurchaseRefs,
} from './purchase-form';
import {
  categoryRowsFrom,
  lineProblems,
  newCategoryRow,
  purchaseTotals,
  sharedClass,
  toCategoryLines,
  type CategoryRow,
} from './purchase-lines';
import { useInFlight } from '@/lib/use-in-flight';
import { MakeRecurringButton } from '@/features/recurring/MakeRecurring';
import { AttachmentsBox } from '@/features/attachments/AttachmentsBox';
import { useFormAttachments } from '@/features/attachments/use-form-attachments';
import type { AttachmentFile } from '@/data/attachments';
import {
  LinkedPurchaseOrdersNote,
  PickedPoRows,
  ReceivePurchaseOrders,
} from '@/features/purchase-orders/AddPurchaseOrdersDrawer';
import {
  pickedProblems,
  pickedTotal,
  toReceipts,
  type PickedPoLine,
} from '@/features/purchase-orders/po-lines';

type Kind = 'expense' | 'check';

interface Values {
  payeeId: string;
  paymentAccountId: string;
  paymentDate: string;
  refNo: string;
  memo: string;
  locationId: string;
  headerClassId: string;
  rows: CategoryRow[];
}

const blank = (): Values => ({
  payeeId: '',
  paymentAccountId: '',
  paymentDate: todayIso(),
  refNo: '',
  memo: '',
  locationId: '',
  headerClassId: '',
  rows: [newCategoryRow(), newCategoryRow()],
});

const fromDetail = (d: ExpenseDetail): Values => ({
  payeeId: d.payeeId,
  paymentAccountId: d.paymentAccountId,
  paymentDate: d.paymentDate,
  refNo: d.refNo,
  memo: d.memo,
  locationId: d.locationId ?? '',
  headerClassId: sharedClass(d.lines),
  rows: categoryRowsFrom(d.lines),
});

/** New expense: `/expenses/new` (spec 3.9). */
export function ExpenseFormPage() {
  const { vendorId } = useSearch({ strict: false }) as { vendorId?: string };
  return (
    <ExpenseForm
      key="new-expense"
      kind="expense"
      expenseId={null}
      initial={{ ...blank(), payeeId: vendorId ?? '' }}
    />
  );
}

/** New check: `/checks/new` (spec 3.10). */
export function CheckFormPage() {
  const { vendorId } = useSearch({ strict: false }) as { vendorId?: string };
  return (
    <ExpenseForm
      key="new-check"
      kind="check"
      expenseId={null}
      initial={{ ...blank(), payeeId: vendorId ?? '' }}
    />
  );
}

/** Edit a saved expense or check: `/expenses/$id`. */
export function ExpenseEditPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const expense = useQuery(q.expense(id));
  if (expense.isError)
    return <LoadError className="mt-10" error={expense.error} onRetry={() => void expense.refetch()} />;
  if (!expense.data) return <Loading label="Loading expense…" />;
  return (
    <ExpenseForm
      key={id}
      kind="expense"
      expenseId={id}
      initial={fromDetail(expense.data)}
      initialFiles={expense.data.attachments}
    />
  );
}

function ExpenseForm({
  kind,
  expenseId,
  initial,
  initialFiles,
}: {
  kind: Kind;
  expenseId: string | null;
  initial: Values;
  /** M8 P7: files already attached (edit). */
  initialFiles?: AttachmentFile[];
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const cf = useCustomFieldValues('Expense', expenseId ?? undefined);
  const queryClient = useQueryClient();
  const sample = useIsSampleData();
  const [v, setV] = useState<Values>(initial);
  const { accounts, dims, categoryOptions, classColumn, billableColumn } = usePurchaseRefs(
    v.paymentAccountId,
  );
  const vendors = useQuery(q.vendors());
  const customers = useQuery(q.customers());
  const files = useFormAttachments('Expense', expenseId, initialFiles);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** M7-3c: purchase order lines to receive on this expense or check. */
  const [poLines, setPoLines] = useState<PickedPoLine[]>([]);
  const set = (patch: Partial<Values>) => setV((cur) => ({ ...cur, ...patch }));

  const isCheck = kind === 'check';
  const paymentAccounts = useMemo(
    () =>
      accountTree(
        (accounts.data ?? []).filter(
          (a) =>
            (a.active || a.id === v.paymentAccountId) &&
            (isCheck ? CHECK_PAYMENT_TYPES : EXPENSE_PAYMENT_TYPES).includes(a.accountType),
        ),
        accounts.data ?? [],
      ),
    [accounts.data, isCheck, v.paymentAccountId],
  );
  const paymentAccount = paymentAccounts.find((a) => a.id === v.paymentAccountId);

  // Default payment account: Settings → Expenses (when it fits this form), else the one last used here (default-account.ts).
  const prefs = useQuery(q.preferences());
  const prefsSettled = prefs.isFetched || prefs.isError;
  useEffect(() => {
    if (!v.paymentAccountId && paymentAccounts.length && prefsSettled) {
      const id = defaultMoneyAccount(
        paymentAccounts.filter((a) => a.active),
        kind,
        prefs.data?.expensePaymentAccountId,
      );
      setV((cur) => ({ ...cur, paymentAccountId: id }));
    }
  }, [paymentAccounts, v.paymentAccountId, prefsSettled, prefs.data, kind]);

  const payeeOptions = useMemo(
    () => [
      ...(vendors.data ?? [])
        .filter((x) => x.active || x.id === v.payeeId)
        .map((x) => ({ value: x.id, label: x.displayName, sub: 'Vendor' })),
      ...(customers.data ?? [])
        .filter((x) => x.active || x.id === v.payeeId)
        .map((x) => ({ value: x.id, label: x.displayName, sub: 'Customer' })),
    ],
    [vendors.data, customers.data, v.payeeId],
  );

  const gridTotals = purchaseTotals(v.rows);
  const totals = { ...gridTotals, total: gridTotals.total + pickedTotal(poLines) };
  // Purchase orders are for vendors only (a customer payee has none).
  const poVendorId = vendors.data?.some((x) => x.id === v.payeeId) ? v.payeeId : '';
  const title = expenseId ? 'Expense' : isCheck ? 'Check' : 'Expense';

  const close = () => {
    // Back to where the form was opened from; straight to the list when it was opened directly.
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/expenses' });
  };

  const addPayee = async (name: string) => {
    if (!name.trim()) return;
    try {
      const vendor = await ds().quickAddVendor(name);
      await queryClient.invalidateQueries({ queryKey: ['vendors'] });
      set({ payeeId: vendor.id });
    } catch (err) {
      setServerError(errorMessage(err));
    }
  };

  const inFlight = useInFlight();
  /** Checks the form and returns the expense to save, or null (errors shown). */
  const checkedExpense = (withPoLines = true): ExpenseInput | null => {
    setServerError(null);
    const errs: Record<string, string> = {};
    if (!v.paymentAccountId)
      errs.paymentAccountId = isCheck ? 'Choose a bank account' : 'Choose a payment account';
    if (!v.paymentDate) errs.paymentDate = 'Enter the payment date';
    if (isCheck && !v.payeeId) errs.payeeId = 'Choose who the check is for';
    const po = withPoLines ? poLines : [];
    const problems = [
      ...lineProblems(
        v.rows,
        [],
        { lines: po.length, cents: pickedTotal(po) },
        { payAccountId: v.paymentAccountId },
      ).map((p) => p.message),
      ...pickedProblems(po),
    ];
    if (problems.length) errs.lines = problems.join('. ');
    setErrors(errs);
    if (Object.keys(errs).length) return null;
    const perTransaction = Boolean(dims.data?.classes.enabled && dims.data.classes.perTransaction);
    return {
      payeeId: v.payeeId,
      paymentAccountId: v.paymentAccountId,
      paymentDate: v.paymentDate,
      refNo: v.refNo,
      memo: v.memo,
      locationId: dims.data?.locations.enabled ? v.locationId || null : null,
      lines: toCategoryLines(v.rows, {
        headerClassId: v.headerClassId,
        perTransaction,
        billable: Boolean(billableColumn),
      }),
      ...(po.length ? { purchaseOrderLines: toReceipts(po) } : {}),
    };
  };

  const save = inFlight(async (action: 'new' | 'close') => {
    const input = checkedExpense();
    if (!input) return;
    const cfProblem = cf.check();
    if (cfProblem) {
      setServerError(cfProblem);
      return;
    }
    setServerError(null);
    setSaving(true);
    try {
      const saved = await ds().saveExpense(expenseId, { ...input, attachments: files.keys() });
      if (!expenseId) rememberAccount(kind, input.paymentAccountId);
      await files.afterSave(saved.id);
      const cfError = await cf.save(saved.id);
      await Promise.all(PURCHASE_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      const what = isCheck ? `Check${v.refNo.trim() ? ` ${v.refNo.trim()}` : ''}` : 'Expense';
      // The picked PO lines are on the saved document now.
      setPoLines([]);
      const savedText = `${what} of ${formatMoney(totals.total, { symbol: true })} saved.`;
      if (cfError) {
        // The expense is saved; stay on it (the custom fields block keeps the values and offers a retry).
        toast(`${savedText} ${cfError}`, 'error');
        if (!expenseId) void navigate({ to: '/expenses/$id', params: { id: saved.id }, replace: true });
        return;
      }
      toast(`${savedText}${sample ? ' Sample data: nothing was sent to the server.' : ''}`);
      if (action === 'close') close();
      else {
        setV({ ...blank(), paymentAccountId: v.paymentAccountId });
        files.reset([]);
        if (expenseId) void navigate({ to: isCheck ? '/checks/new' : '/expenses/new' });
      }
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors);
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  const loadError = accounts.error ?? dims.error ?? vendors.error ?? customers.error;
  if (loadError)
    return (
      <LoadError
        className="mt-10"
        error={loadError}
        onRetry={() => {
          void accounts.refetch();
          void dims.refetch();
          void vendors.refetch();
          void customers.refetch();
        }}
      />
    );
  if (!accounts.data || !dims.data || !vendors.data || !customers.data) return <Loading label="Loading…" />;
  const d = dims.data;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label={title}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('close');
      }}
    >
      <FormTitleBar icon={isCheck ? SquarePen : Receipt} title={title} sample={sample} onClose={close} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1200px] px-6 py-5">
          {expenseId ? <LinkedPurchaseOrdersNote documentType="expense" id={expenseId} /> : null}
          <ReceivePurchaseOrders
            vendorId={poVendorId}
            title={isCheck ? 'Add to check' : 'Add to expense'}
            picked={poLines}
            onChange={setPoLines}
          />
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="exp-payee">Payee</Label>
                <Combobox
                  id="exp-payee"
                  ariaLabel="Payee"
                  placeholder="Choose a payee"
                  options={payeeOptions}
                  value={v.payeeId}
                  onChange={(payeeId) => {
                    set({ payeeId });
                    if (payeeId !== v.payeeId) setPoLines([]);
                  }}
                  onAddNew={(text) => void addPayee(text)}
                  invalid={Boolean(errors.payeeId)}
                />
                <FieldError>{errors.payeeId}</FieldError>
              </div>
              <div className="w-72">
                <Label htmlFor="exp-account">{isCheck ? 'Bank account' : 'Payment account'}</Label>
                <Select
                  id="exp-account"
                  value={v.paymentAccountId}
                  aria-invalid={Boolean(errors.paymentAccountId)}
                  onChange={(e) => set({ paymentAccountId: e.target.value })}
                >
                  {paymentAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fullName}
                    </option>
                  ))}
                </Select>
                <FieldError>{errors.paymentAccountId}</FieldError>
                {paymentAccount && paymentAccount.balance !== null ? (
                  <p className="mt-1 text-xs text-muted">
                    Balance{' '}
                    <span className="num">{formatMoney(paymentAccount.balance, { symbol: true })}</span>
                  </p>
                ) : null}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Amount</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(totals.total, { symbol: true })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-5">
            <div>
              <Label htmlFor="exp-date">Payment date</Label>
              <DateField
                id="exp-date"
                value={v.paymentDate}
                invalid={Boolean(errors.paymentDate)}
                onChange={(paymentDate) => set({ paymentDate })}
              />
              <FieldError>{errors.paymentDate}</FieldError>
            </div>
            <div>
              <Label htmlFor="exp-ref">{isCheck ? 'Check no.' : 'Ref no.'}</Label>
              <Input
                id="exp-ref"
                value={v.refNo}
                maxLength={255}
                onChange={(e) => set({ refNo: e.target.value })}
              />
            </div>
            {d.locations.enabled ? (
              <DimensionSelect
                id="exp-location"
                label={d.locations.label}
                options={d.locations.options}
                value={v.locationId}
                onChange={(locationId) => set({ locationId })}
              />
            ) : null}
            {d.classes.enabled && d.classes.perTransaction ? (
              <DimensionSelect
                id="exp-class"
                label="Class"
                options={d.classes.options}
                value={v.headerClassId}
                onChange={(headerClassId) => set({ headerClassId })}
              />
            ) : null}
          </div>
          <CustomFieldsBlock state={cf} />

          <CategoryGrid
            rows={v.rows}
            onChange={(rows) => set({ rows })}
            accounts={categoryOptions}
            classes={classColumn}
            customers={billableColumn}
          />
          <PickedPoRows
            picked={poLines}
            onRemove={(id) => setPoLines(poLines.filter((p) => p.line.id !== id))}
          />
          <FieldError>{errors.lines}</FieldError>

          <div className="mt-6 grid grid-cols-1 gap-8 pb-8 md:grid-cols-[1fr_340px]">
            <div>
              <Label htmlFor="exp-memo">Memo</Label>
              <Textarea
                id="exp-memo"
                rows={3}
                maxLength={1000}
                value={v.memo}
                onChange={(e) => set({ memo: e.target.value })}
              />
              <AttachmentsBox className="mt-4" files={files.files} onChange={files.setFiles} />
            </div>
            <div className="space-y-2">
              <FormAlert>{serverError}</FormAlert>
              <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
                <div className="flex justify-between py-1.5 font-semibold">
                  <dt>Total</dt>
                  <dd className="num">{formatMoney(totals.total, { symbol: true })}</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </div>
      <PurchaseFooter
        editing={Boolean(expenseId)}
        saving={saving}
        onCancel={close}
        onClear={() => {
          setV(expenseId ? initial : blank());
          files.reset(expenseId ? undefined : []);
          setPoLines([]);
          setErrors({});
          setServerError(null);
        }}
        onSaveNew={() => void save('new')}
        extra={
          <MakeRecurringButton
            txnLabel={isCheck ? 'Check' : 'Expense'}
            defaultName=""
            buildSource={() => {
              // A recurring template never receives purchase order lines.
              const input = checkedExpense(false);
              return input ? { txnType: 'expense', input } : null;
            }}
          />
        }
      />
    </form>
  );
}
