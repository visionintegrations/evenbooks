import { useMemo, useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useFieldArray, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  ChevronDown,
  CircleHelp,
  FileText,
  GripVertical,
  History,
  Paperclip,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { cn } from '@/lib/cn';
import { applyDateKey, dueDateFor, TERMS_OPTIONS, type Terms } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useLocalStorage } from '@/lib/use-local-storage';
import { useShortcutHandler } from '@/lib/shortcuts/provider';
import { mockApi } from '@/mocks/api';
import type { Product } from '@/mocks/fixtures/customers';
import {
  cellNumber,
  defaultInvoice,
  fmtCell,
  invoiceSchema,
  lineCents,
  newLine,
  subtotalFor,
  subtotalLine,
  totalsFor,
  type InvoiceValues,
} from './invoice-schema';

type SaveAction = 'send' | 'new' | 'close' | 'share';
const SAVE_LABELS: Record<SaveAction, string> = {
  send: 'Save and send',
  new: 'Save and new',
  close: 'Save and close',
  share: 'Save and share link',
};

/** Date input with QBO date keys (+/−, T, M/H, Y/R). */
function DateField({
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

/** Invoice form (spec 3.0 + 3.1): classic field set and order, line grid, totals block, dark footer bar. */
export function InvoiceFormPage() {
  const { data: nextNo } = useQuery(q.nextInvoiceNumber());
  if (!nextNo) return <div className="p-10 text-muted">Loading…</div>;
  return <InvoiceForm invoiceNo={nextNo} />;
}

function InvoiceForm({ invoiceNo }: { invoiceNo: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const { data: customers = [] } = useQuery(q.customers());
  const { data: products = [] } = useQuery(q.products());
  const { data: taxRates = [] } = useQuery(q.taxRates());
  const [lastAction, setLastAction] = useLocalStorage<SaveAction>('evenbooks.invoice.saveAction', 'send');
  const [showCc, setShowCc] = useState(false);
  const [cols, setCols] = useLocalStorage('evenbooks.invoice.columns', { serviceDate: false, sku: false });
  const [attachments, setAttachments] = useState<string[]>([]);

  const form = useForm<InvoiceValues>({
    resolver: zodResolver(invoiceSchema),
    defaultValues: defaultInvoice(invoiceNo),
    mode: 'onSubmit',
  });
  const { register, control, setValue, getValues, handleSubmit, reset, formState } = form;
  const lines = useFieldArray({ control, name: 'lines', keyName: 'fieldKey' });
  const watched = useWatch({ control });
  const taxRate = taxRates.find((t) => t.id === watched.taxRateId)?.rate ?? 0;
  const totals = totalsFor(
    {
      lines: getValues('lines'),
      discountKind: watched.discountKind ?? 'percent',
      discountValue: watched.discountValue ?? '',
    },
    taxRate,
  );
  const customer = customers.find((c) => c.id === watched.customerId);

  // Terms → due date (editing the due date by hand is still allowed).
  const onTermsChange = (terms: Terms) => {
    setValue('terms', terms, { shouldDirty: true });
    setValue('dueDate', dueDateFor(getValues('invoiceDate'), terms), { shouldDirty: true });
  };

  const pickCustomer = (id: string) => {
    const c = customers.find((x) => x.id === id);
    setValue('customerId', id, { shouldDirty: true, shouldValidate: formState.isSubmitted });
    if (!c) return;
    // Picking a customer fills email, billing address and terms (spec 3.0 defaults).
    setValue('email', c.email ?? '');
    setValue(
      'billingAddress',
      [c.company && c.company !== c.displayName ? c.company : c.displayName, c.billingAddress].join('\n'),
    );
    onTermsChange(c.terms);
  };

  const close = () => {
    if (formState.isDirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    if (window.history.length > 1) router.history.back();
    else void navigate({ to: '/dashboard' });
  };

  const save = (action: SaveAction | 'save') =>
    handleSubmit(async (values) => {
      const { invoiceNo: no } = await mockApi.saveInvoice(values);
      if (action !== 'save') setLastAction(action);
      const total = formatMoney(totals.total, { symbol: true });
      if (action === 'send') toast(`Invoice ${no} saved (${total}). Sending is simulated in this preview.`);
      else if (action === 'share') toast(`Invoice ${no} saved. Share link copied (simulated).`);
      else toast(`Invoice ${no} saved (${total}). Sample data: nothing was sent to the server.`);
      if (action === 'new') reset(defaultInvoice(String(Number(no) + 1)));
      else if (action === 'close') void navigate({ to: '/dashboard' });
      else reset(values);
    })();

  useShortcutHandler('save-and-new', () => void save('new'), 1);
  useShortcutHandler('save-and-close', () => void save('close'), 1);
  useShortcutHandler('new-expense', close, 1); // Ctrl+Alt+X inside a form = cancel

  const linesError = (formState.errors.lines as { message?: string } | undefined)?.message;

  return (
    <form
      className="flex h-full flex-col bg-bg"
      onSubmit={(e) => {
        e.preventDefault();
        void save('save');
      }}
      noValidate
      aria-label="Invoice"
    >
      {/* Title bar */}
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <FileText className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">
          Invoice <span className="num font-normal text-muted">#{watched.invoiceNo}</span>
        </h1>
        <Badge tone="warning">Sample data</Badge>
        <div className="ml-auto flex items-center gap-1">
          <Popover>
            <PopoverTrigger
              className="rounded-full p-2 text-muted hover:bg-surface-hover"
              aria-label="Recent invoices"
              title="Recent invoices"
            >
              <History className="size-5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-1">
              <p className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
                Recent invoices
              </p>
              {[
                ['1042', 'Cedar Hall Venue', 524_000],
                ['1041', 'Summit Tech Offsite', 1_140_000],
                ['1040', 'Avery Chen', 184_250],
              ].map(([no, who, amt]) => (
                <div
                  key={no}
                  className="flex justify-between rounded-sm px-2 py-1.5 text-sm hover:bg-surface-hover"
                >
                  <span>
                    <span className="num text-muted">{no}</span> {who}
                  </span>
                  <span className="num">{formatMoney(Number(amt), { symbol: true })}</span>
                </div>
              ))}
            </PopoverContent>
          </Popover>
          <Popover>
            <PopoverTrigger
              className="rounded-full p-2 text-muted hover:bg-surface-hover"
              aria-label="Form settings"
              title="Form settings"
            >
              <Settings className="size-5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60">
              <p className="mb-2 text-sm font-semibold">Columns</p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={cols.serviceDate}
                  onCheckedChange={(v) => setCols({ ...cols, serviceDate: v === true })}
                />{' '}
                Service date
              </label>
              <label className="mt-1.5 flex items-center gap-2 text-sm">
                <Checkbox checked={cols.sku} onCheckedChange={(v) => setCols({ ...cols, sku: v === true })} />{' '}
                SKU
              </label>
            </PopoverContent>
          </Popover>
          <button
            type="button"
            className="rounded-full p-2 text-muted hover:bg-surface-hover"
            aria-label="Help"
          >
            <CircleHelp className="size-5" />
          </button>
          <button
            type="button"
            className="rounded-full p-2 text-muted hover:bg-surface-hover"
            aria-label="Close"
            onClick={close}
          >
            <X className="size-5" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1360px] px-6 py-5">
          {/* Header: who top-left, balance due top-right */}
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="flex flex-wrap gap-4">
              <div className="w-72">
                <Label htmlFor="customer">Customer</Label>
                <Combobox
                  id="customer"
                  ariaLabel="Customer"
                  placeholder="Choose a customer"
                  options={customers
                    .filter((c) => c.active)
                    .map((c) => ({ value: c.id, label: c.displayName, sub: c.company }))}
                  value={watched.customerId ?? ''}
                  onChange={pickCustomer}
                  onAddNew={(t) =>
                    toast(
                      t ? `Quick-create “${t}” arrives in Phase 2.` : 'Quick-create arrives in Phase 2.',
                      'info',
                    )
                  }
                  invalid={Boolean(formState.errors.customerId)}
                />
                {formState.errors.customerId ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.customerId.message}</p>
                ) : null}
              </div>
              <div className="w-72">
                <Label htmlFor="email">Customer email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="Separate emails with a comma"
                  aria-invalid={Boolean(formState.errors.email)}
                  {...register('email')}
                />
                <div className="mt-1 flex items-center justify-between">
                  {formState.errors.email ? (
                    <p className="text-xs text-danger">{formState.errors.email.message}</p>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="text-xs text-primary hover:underline"
                    onClick={() => setShowCc(!showCc)}
                  >
                    Cc/Bcc
                  </button>
                </div>
                {showCc ? (
                  <div className="mt-1 space-y-2">
                    <Input aria-label="Cc" placeholder="Cc" {...register('cc')} />
                    <Input aria-label="Bcc" placeholder="Bcc" {...register('bcc')} />
                  </div>
                ) : null}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Balance due</p>
              <p className="num text-[34px] font-semibold leading-tight tracking-tight" aria-live="polite">
                {formatMoney(totals.balanceDue, { symbol: true })}
              </p>
              {customer && customer.openBalance > 0 ? (
                <p className="text-xs text-muted">
                  Customer open balance{' '}
                  <span className="num">{formatMoney(customer.openBalance, { symbol: true })}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[18rem_1fr]">
            <div>
              <Label htmlFor="billing">Billing address</Label>
              <Textarea id="billing" rows={4} {...register('billingAddress')} />
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
              <div>
                <Label htmlFor="terms">Terms</Label>
                <Select
                  id="terms"
                  value={watched.terms}
                  onChange={(e) => onTermsChange(e.target.value as Terms)}
                >
                  {TERMS_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label htmlFor="invoiceDate">Invoice date</Label>
                <DateField
                  id="invoiceDate"
                  value={watched.invoiceDate ?? ''}
                  onChange={(v) => {
                    setValue('invoiceDate', v, { shouldDirty: true });
                    setValue('dueDate', dueDateFor(v, getValues('terms')), { shouldDirty: true });
                  }}
                />
              </div>
              <div>
                <Label htmlFor="dueDate">Due date</Label>
                <DateField
                  id="dueDate"
                  value={watched.dueDate ?? ''}
                  invalid={Boolean(formState.errors.dueDate)}
                  onChange={(v) => setValue('dueDate', v, { shouldDirty: true })}
                />
                {formState.errors.dueDate ? (
                  <p className="mt-1 text-xs text-danger">{formState.errors.dueDate.message}</p>
                ) : null}
              </div>
              <div>
                <Label htmlFor="invoiceNo">Invoice no.</Label>
                <Input id="invoiceNo" className="num" {...register('invoiceNo')} />
              </div>
              <div>
                <Label htmlFor="poNumber">P.O. number</Label>
                <Input id="poNumber" {...register('poNumber')} />
              </div>
              <div>
                <Label htmlFor="salesRep">Sales rep</Label>
                <Input id="salesRep" {...register('salesRep')} />
              </div>
              <div className="col-span-2 sm:col-span-4 lg:col-span-6">
                <Label htmlFor="tags">Tags</Label>
                <Input id="tags" placeholder="Start typing to add a tag" {...register('tags')} />
              </div>
            </div>
          </div>

          <LineGrid form={form} lines={lines} products={products} cols={cols} />
          {linesError ? <p className="mt-1 text-xs text-danger">{linesError}</p> : null}

          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => lines.append([newLine(), newLine(), newLine(), newLine()])}>
              Add lines
            </Button>
            <Button size="sm" onClick={() => lines.replace([newLine(), newLine()])}>
              Clear all lines
            </Button>
            <Button size="sm" onClick={() => lines.append(subtotalLine())}>
              Add subtotal
            </Button>
          </div>

          {/* Footer: messages + attachments left, totals right */}
          <div className="mt-6 grid gap-8 pb-8 md:grid-cols-[1fr_380px]">
            <div className="space-y-4">
              <div>
                <Label htmlFor="msgInvoice">Message on invoice</Label>
                <Textarea
                  id="msgInvoice"
                  rows={3}
                  placeholder="This will show up on the invoice."
                  {...register('messageOnInvoice')}
                />
              </div>
              <div>
                <Label htmlFor="msgStatement">Message on statement</Label>
                <Textarea
                  id="msgStatement"
                  rows={3}
                  placeholder="If you send statements to customers, this will show up as the description for this invoice."
                  {...register('messageOnStatement')}
                />
              </div>
              <div>
                <p className="mb-1 text-[13px] font-medium text-muted">Attachments</p>
                <label
                  className="flex cursor-pointer flex-col items-center gap-1 rounded-md border-2 border-dashed border-border-strong bg-surface px-4 py-5 text-sm text-muted hover:border-primary"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    setAttachments([...attachments, ...Array.from(e.dataTransfer.files).map((f) => f.name)]);
                  }}
                >
                  <Paperclip className="size-4" />
                  <span>
                    <span className="font-medium text-primary">Add attachment</span> or drag and drop. Max
                    file size: 20 MB
                  </span>
                  <input
                    type="file"
                    multiple
                    className="sr-only"
                    onChange={(e) =>
                      setAttachments([...attachments, ...Array.from(e.target.files ?? []).map((f) => f.name)])
                    }
                  />
                </label>
                {attachments.length ? (
                  <ul className="mt-2 space-y-1 text-sm">
                    {attachments.map((a) => (
                      <li key={a} className="flex items-center gap-2">
                        <Paperclip className="size-3.5 text-muted" /> {a}
                        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
                          <Checkbox defaultChecked /> Attach to email
                        </label>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
            <TotalsBlock form={form} totals={totals} taxRates={taxRates} />
          </div>
        </div>
      </div>

      {/* Sticky dark footer bar */}
      <div className="flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="footer"
          onClick={() => {
            if (!formState.isDirty || window.confirm('Clear this invoice?'))
              reset(defaultInvoice(getValues('invoiceNo')));
          }}
        >
          Clear
        </Button>
        <div className="mx-auto flex items-center gap-1">
          <Button variant="ghost" className="text-footer-bar-fg hover:bg-white/10">
            Print or Preview
          </Button>
          <Button variant="ghost" className="text-footer-bar-fg hover:bg-white/10">
            Make recurring
          </Button>
          <Button variant="ghost" className="text-footer-bar-fg hover:bg-white/10">
            Customize
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="text-footer-bar-fg hover:bg-white/10" disabled>
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>Copy</DropdownMenuItem>
              <DropdownMenuItem>Void</DropdownMenuItem>
              <DropdownMenuItem>Transaction journal</DropdownMenuItem>
              <DropdownMenuItem>Audit history</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <Button variant="footer" type="submit" disabled={formState.isSubmitting}>
          Save
        </Button>
        <div className="flex">
          <Button
            variant="footer-primary"
            className="rounded-r-none"
            onClick={() => void save(lastAction)}
            disabled={formState.isSubmitting}
          >
            {SAVE_LABELS[lastAction]}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="footer-primary"
                className="rounded-l-none border-l border-white/30 px-2"
                aria-label="More save options"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {(Object.keys(SAVE_LABELS) as SaveAction[])
                .filter((a) => a !== lastAction)
                .map((a) => (
                  <DropdownMenuItem key={a} onSelect={() => void save(a)}>
                    {SAVE_LABELS[a]}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </form>
  );
}

type Form = UseFormReturn<InvoiceValues>;

function LineGrid({
  form,
  lines,
  products,
  cols,
}: {
  form: Form;
  lines: ReturnType<typeof useFieldArray<InvoiceValues, 'lines', 'fieldKey'>>;
  products: Product[];
  cols: { serviceDate: boolean; sku: boolean };
}) {
  const { register, setValue, getValues, control } = form;
  const values = useWatch({ control, name: 'lines' });
  const productOptions = useMemo(
    () => products.map((p) => ({ value: p.id, label: p.name, sub: p.sku })),
    [products],
  );

  // Typing in the last row adds a new blank row (QBO grid behaviour).
  const touchRow = (index: number) => {
    if (index === getValues('lines').length - 1) lines.append(newLine(), { shouldFocus: false });
  };

  const recalc = (index: number, changed: 'qty' | 'rate' | 'amount') => {
    const l = getValues(`lines.${index}`);
    const qty = cellNumber(l.qty);
    const rate = cellNumber(l.rate);
    const amount = cellNumber(l.amount);
    if (changed === 'amount') {
      // Editing Amount back-computes Rate.
      if (amount !== null && qty) setValue(`lines.${index}.rate`, fmtCell(amount / qty, 4));
    } else if (qty !== null && rate !== null) {
      setValue(
        `lines.${index}.amount`,
        fmtCell(lineCents({ ...l, qty: String(qty), rate: String(rate) }) / 100),
      );
    } else if (rate !== null && qty === null && changed === 'rate') {
      setValue(`lines.${index}.qty`, '1');
      setValue(`lines.${index}.amount`, fmtCell(rate));
    }
  };

  /** QuickMath on blur: evaluate the expression in place. */
  const quickMath = (index: number, field: 'qty' | 'rate' | 'amount') => {
    const raw = getValues(`lines.${index}.${field}`);
    if (!raw) return;
    const n = cellNumber(raw);
    if (n === null) return;
    setValue(`lines.${index}.${field}`, fmtCell(n, field === 'amount' ? 2 : 4), { shouldDirty: true });
    recalc(index, field);
  };

  const pickProduct = (index: number, id: string) => {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    setValue(`lines.${index}.productId`, id, { shouldDirty: true });
    setValue(`lines.${index}.description`, p.description);
    setValue(`lines.${index}.rate`, fmtCell(p.rate / 100, 4));
    setValue(`lines.${index}.taxable`, p.taxable);
    if (!getValues(`lines.${index}.qty`)) setValue(`lines.${index}.qty`, '1');
    recalc(index, 'rate');
    touchRow(index);
  };

  const cellInput =
    'h-8 w-full rounded-sm border border-transparent bg-transparent px-1.5 text-sm outline-none hover:border-border-strong focus:border-primary focus:bg-surface';
  const th = 'h-9 px-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted';

  return (
    <div className="mt-6 overflow-x-auto rounded-md border border-border bg-surface">
      <table className="w-full min-w-[960px] border-collapse text-sm" aria-label="Product or service lines">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th className={cn(th, 'w-14 pl-3')}>#</th>
            {cols.serviceDate ? <th className={cn(th, 'w-36')}>Service date</th> : null}
            <th className={cn(th, 'w-56')}>Product/Service</th>
            {cols.sku ? <th className={cn(th, 'w-24')}>SKU</th> : null}
            <th className={th}>Description</th>
            <th className={cn(th, 'w-20 text-right')}>Qty</th>
            <th className={cn(th, 'w-28 text-right')}>Rate</th>
            <th className={cn(th, 'w-32 text-right')}>Amount</th>
            <th className={cn(th, 'w-14 text-center')}>Tax</th>
            <th className="w-10" aria-label="Delete" />
          </tr>
        </thead>
        <tbody>
          {lines.fields.map((field, index) => {
            const l = values?.[index];
            if (field.kind === 'subtotal') {
              return (
                <tr key={field.fieldKey} className="border-b border-border bg-surface-2">
                  <td className="pl-3 text-muted">
                    <span className="inline-flex items-center gap-1">
                      <GripVertical className="size-4 text-subtle" aria-hidden />
                      {index + 1}
                    </span>
                  </td>
                  <td
                    colSpan={(cols.serviceDate ? 1 : 0) + (cols.sku ? 1 : 0) + 4}
                    className="px-1.5 py-1.5 text-right font-semibold"
                  >
                    Subtotal
                  </td>
                  <td className="num px-1.5 text-right font-semibold">
                    {formatMoney(subtotalFor(getValues('lines'), index), { symbol: true })}
                  </td>
                  <td />
                  <td className="text-center">
                    <button
                      type="button"
                      aria-label={`Delete line ${index + 1}`}
                      onClick={() => lines.remove(index)}
                      className="rounded-sm p-1 text-muted hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            }
            const product = products.find((p) => p.id === l?.productId);
            return (
              <tr
                key={field.fieldKey}
                className="border-b border-border last:border-b-0 hover:bg-surface-hover/60 focus-within:bg-primary-soft/40"
              >
                <td className="pl-3 text-muted">
                  <span className="inline-flex items-center gap-1">
                    <GripVertical className="size-4 cursor-grab text-subtle" aria-hidden />
                    <span className="num">{index + 1}</span>
                  </span>
                </td>
                {cols.serviceDate ? (
                  <td className="px-0.5 py-0.5">
                    <input
                      type="date"
                      aria-label={`Service date, line ${index + 1}`}
                      className={cellInput}
                      {...register(`lines.${index}.serviceDate`, { onChange: () => touchRow(index) })}
                    />
                  </td>
                ) : null}
                <td className="px-0.5 py-0.5">
                  <Combobox
                    ariaLabel={`Product or service, line ${index + 1}`}
                    options={productOptions}
                    value={l?.productId ?? ''}
                    onChange={(id) => pickProduct(index, id)}
                    inputClassName="border-transparent bg-transparent shadow-none hover:border-border-strong"
                  />
                </td>
                {cols.sku ? <td className="px-1.5 text-muted">{product?.sku ?? ''}</td> : null}
                <td className="px-0.5 py-0.5">
                  <input
                    aria-label={`Description, line ${index + 1}`}
                    className={cellInput}
                    {...register(`lines.${index}.description`, { onChange: () => touchRow(index) })}
                  />
                </td>
                {(['qty', 'rate', 'amount'] as const).map((f) => (
                  <td key={f} className="px-0.5 py-0.5">
                    <input
                      inputMode="decimal"
                      aria-label={`${f === 'qty' ? 'Quantity' : f === 'rate' ? 'Rate' : 'Amount'}, line ${index + 1}`}
                      className={cn(cellInput, 'num text-right')}
                      {...register(`lines.${index}.${f}`, {
                        onChange: () => {
                          touchRow(index);
                          if (/^[\d.,]*$/.test(getValues(`lines.${index}.${f}`))) recalc(index, f);
                        },
                        onBlur: () => quickMath(index, f),
                      })}
                    />
                  </td>
                ))}
                <td className="text-center">
                  <Checkbox
                    aria-label={`Taxable, line ${index + 1}`}
                    checked={Boolean(l?.taxable)}
                    onCheckedChange={(v) =>
                      setValue(`lines.${index}.taxable`, v === true, { shouldDirty: true })
                    }
                  />
                </td>
                <td className="text-center">
                  <button
                    type="button"
                    aria-label={`Delete line ${index + 1}`}
                    onClick={() =>
                      lines.fields.length > 1 ? lines.remove(index) : lines.replace([newLine()])
                    }
                    className="rounded-sm p-1 text-muted hover:text-danger"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TotalsBlock({
  form,
  totals,
  taxRates,
}: {
  form: Form;
  totals: ReturnType<typeof totalsFor>;
  taxRates: { id: string; label: string; rate: number }[];
}) {
  const { register, control } = form;
  // Controlled: the options load asynchronously, so an uncontrolled select would show the first option.
  const taxRateId = useWatch({ control, name: 'taxRateId' });
  const row = 'flex items-center justify-between gap-3 py-1.5';
  return (
    <dl className="self-start rounded-md border border-border bg-surface px-4 py-3 text-sm">
      <div className={row}>
        <dt className="font-medium">Subtotal</dt>
        <dd className="num">{formatMoney(totals.subtotal, { symbol: true })}</dd>
      </div>
      <div className={row}>
        <dt className="flex items-center gap-2">
          <span className="sr-only">Discount type</span>
          <Select aria-label="Discount type" className="h-7 w-44" {...register('discountKind')}>
            <option value="percent">Discount percent</option>
            <option value="value">Discount value</option>
          </Select>
          <Input
            aria-label="Discount"
            className="num h-7 w-20 text-right"
            inputMode="decimal"
            {...register('discountValue')}
          />
        </dt>
        <dd className="num">
          {totals.discount
            ? formatMoney(-totals.discount, { symbol: true })
            : formatMoney(0, { symbol: true })}
        </dd>
      </div>
      <div className={row}>
        <dt className="text-muted">Taxable subtotal</dt>
        <dd className="num text-muted">{formatMoney(totals.taxableSubtotal, { symbol: true })}</dd>
      </div>
      <div className={row}>
        <dt className="flex items-center gap-2">
          <Select
            aria-label="Sales tax rate"
            className="h-7 w-48"
            value={taxRateId}
            onChange={(e) => form.setValue('taxRateId', e.target.value, { shouldDirty: true })}
          >
            {taxRates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </dt>
        <dd className="num">{formatMoney(totals.tax, { symbol: true })}</dd>
      </div>
      <div className={cn(row, 'mt-1 border-t border-border pt-2.5')}>
        <dt className="font-semibold">Total</dt>
        <dd className="num font-semibold">{formatMoney(totals.total, { symbol: true })}</dd>
      </div>
      <div className={cn(row, 'border-t border-border pt-2.5 text-base')}>
        <dt className="font-semibold">Balance due</dt>
        <dd className="num font-semibold">{formatMoney(totals.balanceDue, { symbol: true })}</dd>
      </div>
    </dl>
  );
}
