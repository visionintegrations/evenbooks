import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useCan, useSettingsAccess } from '@/lib/permissions';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account, CompanySettings, DimensionSettings, Preferences } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { CHECK_PAYMENT_TYPES, EXPENSE_PAYMENT_TYPES } from '@/lib/accounts';
import { cn } from '@/lib/cn';
import { MileageSettingsSections } from '@/features/mileage/MileageSettingsSections';
import { FiscalYearAndCloseRows } from './AccountingSettingsSection';
import { BillableSettingsSection } from './BillableSettingsSection';
import { ProductsSettingsSection } from './ItemDefaultAccountsSection';
import { PaymentsSettingsPanel } from './PaymentsSettingsSection';
import { SecuritySettingsSections } from './SecuritySettingsSection';
import { ClassicFeaturesNotice } from './ClassicFeaturesNotice';
import { SalesMessagesSection, SalesNumberingSection } from './SalesNumberingSections';
import { CurrencySettingsSection } from './CurrencySettingsSection';
import { BillApprovalSettingsSection } from '@/features/bill-approvals/BillApprovalSettingsSection';
import {
  accountingMethodLabel,
  accountNumbersLabel,
  accountNumbersPatch,
  addressPatch,
  categoriesSummary,
  changedPreferences,
  companyNameErrors,
  companyNamePatch,
  DATE_FORMATS,
  dateFormatLabel,
  formatCompanyAddress,
  LOCATION_LABELS,
  SETTINGS_TABS,
  tabFrom,
  timezoneChoices,
  type SettingsTab,
} from './settings-model';
import {
  SectionEditor,
  SettingRow,
  SettingsEditProvider,
  SettingsSection,
  UnavailableRow,
  useSettingsEdit,
} from './SettingsSection';
import { AppName } from '@/components/brand/AppName';

/** Account and settings (spec §7): vertical tabs, section-at-a-time editing, Done. */
export function SettingsPage() {
  const search = useSearch({ strict: false }) as { tab?: string };
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const tab = tabFrom(search.tab);

  return (
    <SettingsEditProvider>
      <ResetEditOnTab tab={tab} />
      <div className="mx-auto max-w-[1180px] px-6 py-5">
        <h1 className="text-2xl font-semibold tracking-tight">
          Account and settings {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        <div className="mt-5 flex gap-6">
          <TabRail tab={tab} onTab={(t) => void navigate({ to: '/settings', search: { tab: t } })} />
          <div className="min-w-0 flex-1">
            <TabBody tab={tab} />
          </div>
        </div>
      </div>
    </SettingsEditProvider>
  );
}

/** A tab switch that went through (the unsaved-changes guard allowed it) closes any open editor. */
function ResetEditOnTab({ tab }: { tab: SettingsTab }) {
  const { setEditing } = useSettingsEdit();
  useEffect(() => setEditing(null), [tab, setEditing]);
  return null;
}

function TabRail({ tab, onTab }: { tab: SettingsTab; onTab: (t: SettingsTab) => void }) {
  return (
    <nav aria-label="Settings" className="w-44 shrink-0">
      <ul role="tablist" aria-orientation="vertical" className="flex flex-col gap-0.5">
        {SETTINGS_TABS.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={cn(
                'w-full rounded-sm border-l-4 border-transparent px-3 py-2 text-left text-sm font-medium hover:bg-surface-hover',
                tab === t.id && 'border-primary bg-surface-2',
                !t.available && 'text-subtle',
              )}
              onClick={() => onTab(t.id)}
            >
              {t.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function TabBody({ tab }: { tab: SettingsTab }) {
  switch (tab) {
    case 'company':
      return <CompanyTab />;
    case 'usage':
      return <UsageTab />;
    case 'sales':
      return <SalesTab />;
    case 'expenses':
      return <ExpensesTab />;
    case 'advanced':
      return <AdvancedTab />;
    case 'payments':
      return (
        <Panel title="Payments">
          <PaymentsSettingsPanel />
        </Panel>
      );
    default:
      return (
        <Panel title={SETTINGS_TABS.find((t) => t.id === tab)!.label}>
          <p className="px-5 py-6 text-sm italic text-subtle">
            Not available yet. These settings arrive with the features they control.
          </p>
        </Panel>
      );
  }
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="tabpanel" aria-label={title} className="rounded-md border border-border bg-surface">
      {children}
    </div>
  );
}

function Field({
  id,
  label,
  error,
  children,
  className,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

// --- Data hooks -------------------------------------------------------------------------------------------------

function useSaveCompany() {
  const queryClient = useQueryClient();
  return async (patch: Parameters<ReturnType<typeof ds>['saveCompanySettings']>[0]) => {
    await ds().saveCompanySettings(patch);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['settings'] }),
      queryClient.invalidateQueries({ queryKey: ['base-currency'] }),
      // The top-bar company name and Switch company read the company list.
      queryClient.invalidateQueries({ queryKey: ['companies'] }),
    ]);
  };
}

function useSavePreferences(current: Preferences) {
  const queryClient = useQueryClient();
  return async (next: Partial<Preferences>) => {
    const patch = changedPreferences(current, next);
    if (Object.keys(patch).length) await ds().savePreferences(patch);
    await queryClient.invalidateQueries({ queryKey: ['settings'] });
  };
}

function Loader<T>({
  query,
  label,
  children,
}: {
  query: { data?: T; error: unknown; isError: boolean; refetch: () => unknown };
  label: string;
  children: (data: T) => ReactNode;
}) {
  if (query.isError) return <LoadError error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data === undefined) return <Loading label={label} />;
  return <>{children(query.data)}</>;
}

// --- Company ----------------------------------------------------------------------------------------------------

function CompanyTab() {
  const company = useQuery(q.companySettings());
  return (
    <Panel title="Company">
      <Loader query={company} label="Loading company settings…">
        {(c) => <CompanySections c={c} />}
      </Loader>
    </Panel>
  );
}

function CompanySections({ c }: { c: CompanySettings }) {
  const { company: canEdit } = useSettingsAccess();
  return (
    <>
      <SettingsSection
        id="company-name"
        title="Company name"
        read={
          <>
            <SettingRow label="Company name">{c.name}</SettingRow>
            <UnavailableRow label="Legal name" />
            <SettingRow label="EIN / Tax ID">{c.taxNumber}</SettingRow>
          </>
        }
        editor={canEdit ? (close) => <CompanyNameEditor c={c} close={close} /> : undefined}
      />
      <SettingsSection
        id="company-type"
        title="Company type"
        read={<SettingRow label="Industry">{c.industry}</SettingRow>}
        editor={canEdit ? (close) => <IndustryEditor c={c} close={close} /> : undefined}
      />
      <SettingsSection
        id="company-contact"
        title="Company contact info"
        read={
          <>
            <UnavailableRow label="Company email" />
            <SettingRow label="Company phone">{c.address.phone}</SettingRow>
            <UnavailableRow label="Website" />
          </>
        }
        editor={canEdit ? (close) => <PhoneEditor c={c} close={close} /> : undefined}
      />
      <SettingsSection
        id="company-address"
        title="Address"
        read={
          <>
            <SettingRow label="Company address">{formatCompanyAddress(c.address)}</SettingRow>
            <SettingRow label="Country">{c.location}</SettingRow>
          </>
        }
        editor={canEdit ? (close) => <AddressEditor c={c} close={close} /> : undefined}
      />
    </>
  );
}

function CompanyNameEditor({ c, close }: { c: CompanySettings; close: () => void }) {
  const save = useSaveCompany();
  const [f, setF] = useState({ name: c.name, taxNumber: c.taxNumber });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Company name"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const errs = companyNameErrors(f);
        if (Object.keys(errs).length) return errs;
        await save(companyNamePatch(f));
      }}
    >
      <Field id="set-company-name" label="Company name" error={errors.name} className="max-w-md">
        <Input
          id="set-company-name"
          value={f.name}
          aria-invalid={Boolean(errors.name)}
          onChange={(e) => setF({ ...f, name: e.target.value })}
        />
      </Field>
      <Field id="set-tax-number" label="EIN / Tax ID" className="max-w-xs">
        <Input
          id="set-tax-number"
          value={f.taxNumber}
          onChange={(e) => setF({ ...f, taxNumber: e.target.value })}
        />
      </Field>
    </SectionEditor>
  );
}

function IndustryEditor({ c, close }: { c: CompanySettings; close: () => void }) {
  const save = useSaveCompany();
  const [industry, setIndustry] = useState(c.industry);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Company type"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={() => save({ industry: industry.trim() })}
    >
      <Field id="set-industry" label="Industry" className="max-w-md">
        <Input id="set-industry" value={industry} onChange={(e) => setIndustry(e.target.value)} />
      </Field>
    </SectionEditor>
  );
}

function PhoneEditor({ c, close }: { c: CompanySettings; close: () => void }) {
  const save = useSaveCompany();
  const [phone, setPhone] = useState(c.address.phone);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Company contact info"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={() => save(addressPatch(c.address, { phone }))}
    >
      <Field id="set-phone" label="Company phone" className="max-w-xs">
        <Input id="set-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <p className="text-xs text-muted">Company email and website are not available yet.</p>
    </SectionEditor>
  );
}

function AddressEditor({ c, close }: { c: CompanySettings; close: () => void }) {
  const save = useSaveCompany();
  const [a, setA] = useState(c.address);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const input = (key: keyof typeof a, label: string, className?: string) => (
    <Field id={`set-${key}`} label={label} className={className}>
      <Input id={`set-${key}`} value={a[key]} onChange={(e) => setA({ ...a, [key]: e.target.value })} />
    </Field>
  );
  return (
    <SectionEditor
      label="Address"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={() => save(addressPatch(c.address, a))}
    >
      <div className="grid grid-cols-1 max-w-xl gap-3">
        {input('address1', 'Street address')}
        {input('address2', 'Street address 2')}
        <div className="grid grid-cols-3 gap-3">
          {input('city', 'City')}
          {input('stateProvince', 'State')}
          {input('postalCode', 'ZIP code')}
        </div>
        <p className="text-xs text-muted">Country: {c.location || '—'} (set when the company was created).</p>
      </div>
    </SectionEditor>
  );
}

// --- Usage ------------------------------------------------------------------------------------------------------

function UsageTab() {
  const accounts = useQuery(q.accounts());
  const dims = useQuery(q.dimensions());
  return (
    <Panel title="Usage">
      <SettingsSection
        id="usage"
        title="Usage"
        read={
          <>
            <SettingRow label="Accounts in your chart">
              {accounts.data ? String(accounts.data.filter((a) => a.active).length) : '…'}
            </SettingRow>
            <SettingRow label="Classes and locations">
              {dims.data
                ? String(dims.data.classes.options.length + dims.data.locations.options.length)
                : '…'}
            </SettingRow>
            <SettingRow label="Limits">
              None. <AppName /> has no plan limits.
            </SettingRow>
          </>
        }
      />
    </Panel>
  );
}

// --- Sales ------------------------------------------------------------------------------------------------------

function SalesTab() {
  const prefs = useQuery(q.preferences());
  return (
    <Panel title="Sales">
      <Loader query={prefs} label="Loading sales settings…">
        {(p) => <SalesSections p={p} />}
      </Loader>
    </Panel>
  );
}

function SalesSections({ p }: { p: Preferences }) {
  const can = useCan();
  const caps = useQuery(q.capabilities());
  const terms = useQuery(q.paymentTerms());
  const termsOn = Boolean(caps.data?.customerProfiles);
  const preferred = termsOn ? terms.data?.find((t) => t.isDefault) : undefined;
  return (
    <>
      <SettingsSection
        id="sales-terms"
        title="Preferred invoice terms"
        read={
          <SettingRow label="Preferred invoice terms">
            {termsOn ? (preferred?.name ?? 'None') : ''}
          </SettingRow>
        }
        editor={termsOn && can('Customer', 'Edit') ? (close) => <TermsEditor close={close} /> : undefined}
        disabledNote={termsOn ? undefined : 'Needs payment terms on the server.'}
      />
      <SalesNumberingSection p={p} />
      <SalesMessagesSection p={p} />
      <ProductsSettingsSection p={p} />
      <SettingsSection
        id="sales-content"
        title="Sales form content"
        read={
          <>
            {[
              'Preferred delivery method',
              'Shipping',
              'Service date',
              'Discount',
              'Deposit',
              'Tips (gratuity)',
              'Tags',
            ].map((l) => (
              <UnavailableRow key={l} label={l} />
            ))}
            <SettingRow label="Custom fields">
              <Link to="/settings/custom-fields" className="text-primary hover:underline">
                Manage custom fields
              </Link>
            </SettingRow>
          </>
        }
      />
      {['Progress invoicing', 'Late fees', 'Reminders', 'Online delivery', 'Statements'].map((t) => (
        <SettingsSection key={t} id={`sales-${t}`} title={t} read={<UnavailableRow label={t} />} />
      ))}
    </>
  );
}

function TermsEditor({ close }: { close: () => void }) {
  const queryClient = useQueryClient();
  const terms = useQuery(q.paymentTerms());
  const current = terms.data?.find((t) => t.isDefault)?.id ?? '';
  const [termId, setTermId] = useState(current);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Preferred invoice terms"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        if (termId !== current) await ds().setDefaultTerm(termId || null);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['payment-terms'] }),
          queryClient.invalidateQueries({ queryKey: ['capabilities'] }),
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
        ]);
      }}
    >
      <Field id="set-terms" label="Preferred invoice terms" className="max-w-xs">
        <Select id="set-terms" value={termId} onChange={(e) => setTermId(e.target.value)}>
          <option value="">None</option>
          {(terms.data ?? [])
            .filter((t) => t.active || t.id === current)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
        </Select>
      </Field>
    </SectionEditor>
  );
}

// --- Expenses ---------------------------------------------------------------------------------------------------

function ExpensesTab() {
  const prefs = useQuery(q.preferences());
  return (
    <Panel title="Expenses">
      <Loader query={prefs} label="Loading expense settings…">
        {(p) => <ExpensesSections p={p} />}
      </Loader>
    </Panel>
  );
}

const accountChoices = (accounts: Account[], types: string[], keep: string | null) =>
  accounts
    .filter((a) => (a.active || a.id === keep) && types.includes(a.accountType))
    .sort((a, b) => a.name.localeCompare(b.name));

function ExpensesSections({ p }: { p: Preferences }) {
  const { accounting } = useSettingsAccess();
  const accounts = useQuery(q.accounts());
  const purchaseOrders = useQuery(q.purchaseOrdersEnabled()).data === true;
  const name = (id: string | null) =>
    id ? (accounts.data?.find((a) => a.id === id)?.name ?? '') : 'Last used bank account';
  return (
    <>
      <SettingsSection
        id="expenses-bills"
        title="Bills and expenses"
        read={
          <>
            <SettingRow label="Default payment account for expenses">
              {name(p.expensePaymentAccountId)}
            </SettingRow>
            <SettingRow label="Default payment account for bill payments">
              {name(p.billPaymentAccountId)}
            </SettingRow>
            {[
              'Show Items table on expense and purchase forms',
              'Show Tags field',
              'Track expenses and items by customer',
              'Default bill payment terms',
            ].map((l) => (
              <UnavailableRow key={l} label={l} />
            ))}
          </>
        }
        editor={
          accounting && accounts.data
            ? (close) => <PaymentAccountsEditor p={p} accounts={accounts.data} close={close} />
            : undefined
        }
      />
      <BillableSettingsSection />
      <BillApprovalSettingsSection />
      <SettingsSection
        id="expenses-po"
        title="Purchase orders"
        read={
          <>
            {purchaseOrders ? (
              <SettingRow label="Use purchase orders">On</SettingRow>
            ) : (
              <UnavailableRow label="Use purchase orders" />
            )}
            <UnavailableRow label="Custom transaction numbers" />
          </>
        }
      />
      <SettingsSection
        id="expenses-messages"
        title="Messages"
        read={<UnavailableRow label="Default email message to vendors" />}
      />
      <MileageSettingsSections />
    </>
  );
}

function PaymentAccountsEditor({
  p,
  accounts,
  close,
}: {
  p: Preferences;
  accounts: Account[];
  close: () => void;
}) {
  const save = useSavePreferences(p);
  const [expense, setExpense] = useState(p.expensePaymentAccountId ?? '');
  const [bill, setBill] = useState(p.billPaymentAccountId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const expenseChoices = useMemo(
    () => accountChoices(accounts, EXPENSE_PAYMENT_TYPES, p.expensePaymentAccountId),
    [accounts, p.expensePaymentAccountId],
  );
  const billChoices = useMemo(
    () => accountChoices(accounts, CHECK_PAYMENT_TYPES, p.billPaymentAccountId),
    [accounts, p.billPaymentAccountId],
  );
  return (
    <SectionEditor
      label="Bills and expenses"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={() => save({ expensePaymentAccountId: expense || null, billPaymentAccountId: bill || null })}
    >
      <Field id="set-exp-account" label="Default payment account for expenses" className="max-w-sm">
        <Select id="set-exp-account" value={expense} onChange={(e) => setExpense(e.target.value)}>
          <option value="">Last used bank account</option>
          {expenseChoices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="set-bill-account" label="Default payment account for bill payments" className="max-w-sm">
        <Select id="set-bill-account" value={bill} onChange={(e) => setBill(e.target.value)}>
          <option value="">Last used bank account</option>
          {billChoices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </Field>
    </SectionEditor>
  );
}

// --- Advanced ---------------------------------------------------------------------------------------------------

function AdvancedTab() {
  const company = useQuery(q.companySettings());
  const prefs = useQuery(q.preferences());
  return (
    <Panel title="Advanced">
      <Loader query={company} label="Loading settings…">
        {(c) => (
          <Loader query={prefs} label="Loading settings…">
            {(p) => <AdvancedSections c={c} p={p} />}
          </Loader>
        )}
      </Loader>
    </Panel>
  );
}

function AdvancedSections({ c, p }: { c: CompanySettings; p: Preferences }) {
  const access = useSettingsAccess();
  const dims = useQuery(q.dimensionSettings());
  const d = dims.data ?? null;
  const summary = d ? categoriesSummary(d) : null;
  return (
    <>
      {/* P10a: classic branches / warehouses on (ADR-0003). */}
      <ClassicFeaturesNotice />
      <SettingsSection
        id="adv-accounting"
        title="Accounting"
        read={
          <>
            <SettingRow label="Accounting method">{accountingMethodLabel(p.accountingBasis)}</SettingRow>
          </>
        }
        editor={access.accounting ? (close) => <AccountingEditor p={p} close={close} /> : undefined}
      />
      {/* B4: first month of fiscal year (audited, closing-date aware) and Close the books. */}
      <div className="border-b border-border px-5 [&>section:first-child]:border-t-0">
        <FiscalYearAndCloseRows />
      </div>
      <SettingsSection
        id="adv-coa"
        title="Chart of accounts"
        read={
          <>
            <SettingRow label="Enable account numbers">{accountNumbersLabel(p)}</SettingRow>
          </>
        }
        editor={access.accounting ? (close) => <AccountNumbersEditor p={p} close={close} /> : undefined}
      />
      <SettingsSection
        id="adv-categories"
        title="Categories"
        read={
          <>
            <SettingRow label="Track classes">{summary?.classes ?? ''}</SettingRow>
            <SettingRow label="Track locations">{summary?.locations ?? ''}</SettingRow>
          </>
        }
        editor={d && access.accounting ? (close) => <CategoriesEditor d={d} close={close} /> : undefined}
        disabledNote={
          dims.isPending ? undefined : d ? undefined : 'Needs class and location tracking on the server.'
        }
      />
      {/* M8-FX slice 2: home currency (read-only) and the one-way multi-currency switch. */}
      <CurrencySettingsSection homeCurrency={c.baseCurrency} />
      <SettingsSection
        id="adv-other"
        title="Other preferences"
        read={
          <>
            <SettingRow label="Date format">{dateFormatLabel(c.dateFormat)}</SettingRow>
            <SettingRow label="Time zone">{c.timezone}</SettingRow>
            <SettingRow label="Warn if duplicate journal number is used">Always on</SettingRow>
            <UnavailableRow label="Customer label" />
            <UnavailableRow label="Sign me out if inactive for" />
          </>
        }
        editor={access.company ? (close) => <OtherPrefsEditor c={c} close={close} /> : undefined}
      />
      {/* M8b: require two-step, members' two-step status and reset, sign-in activity (administrators). */}
      <SecuritySettingsSections />
    </>
  );
}

function AccountingEditor({ p, close }: { p: Preferences; close: () => void }) {
  const savePrefs = useSavePreferences(p);
  const [basis, setBasis] = useState(p.accountingBasis);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Accounting"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        await savePrefs({ accountingBasis: basis });
      }}
    >
      <Field id="set-basis" label="Accounting method" className="max-w-xs">
        <Select
          id="set-basis"
          value={basis}
          onChange={(e) => setBasis(e.target.value === 'cash' ? 'cash' : 'accrual')}
        >
          <option value="accrual">Accrual</option>
          <option value="cash">Cash</option>
        </Select>
      </Field>
    </SectionEditor>
  );
}

/** G27: account numbers on means every account needs its own number (the engine enforces both rules). */
function AccountNumbersEditor({ p, close }: { p: Preferences; close: () => void }) {
  const savePrefs = useSavePreferences(p);
  const queryClient = useQueryClient();
  const [on, setOn] = useState(p.accountNumbersRequired);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Chart of accounts"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        await savePrefs(accountNumbersPatch(on));
        await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={on}
          onCheckedChange={(v) => setOn(v === true)}
          aria-label="Enable account numbers"
        />
        Enable account numbers
      </label>
      <p className="ml-6 text-xs text-muted">
        When this is on, every new or edited account needs a number, and no two accounts can share one.
        Accounts you already have keep their numbers; give the ones without a number one the next time you
        edit them.
      </p>
    </SectionEditor>
  );
}

function CategoriesEditor({ d, close }: { d: DimensionSettings; close: () => void }) {
  const queryClient = useQueryClient();
  const [f, setF] = useState(d);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Categories"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        await ds().saveDimensionSettings(f);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['dimensions'] }),
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
        ]);
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={f.trackClasses}
          onCheckedChange={(v) => setF({ ...f, trackClasses: v === true })}
          aria-label="Track classes"
        />
        Track classes
      </label>
      {f.trackClasses ? (
        <Field id="set-class-assign" label="Assign classes" className="ml-6 max-w-xs">
          <Select
            id="set-class-assign"
            value={f.classPerTransaction ? 'transaction' : 'row'}
            onChange={(e) => setF({ ...f, classPerTransaction: e.target.value === 'transaction' })}
          >
            <option value="row">One to each row in transaction</option>
            <option value="transaction">One to entire transaction</option>
          </Select>
        </Field>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={f.trackLocations}
          onCheckedChange={(v) => setF({ ...f, trackLocations: v === true })}
          aria-label="Track locations"
        />
        Track locations
      </label>
      {f.trackLocations ? (
        <Field id="set-location-label" label="Location label" className="ml-6 max-w-xs">
          <Select
            id="set-location-label"
            value={f.locationLabel}
            onChange={(e) => setF({ ...f, locationLabel: e.target.value })}
          >
            {LOCATION_LABELS.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
    </SectionEditor>
  );
}

function OtherPrefsEditor({ c, close }: { c: CompanySettings; close: () => void }) {
  const save = useSaveCompany();
  const [dateFormat, setDateFormat] = useState(c.dateFormat);
  const [timezone, setTimezone] = useState(c.timezone);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Other preferences"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const patch = {
          ...(dateFormat !== c.dateFormat ? { dateFormat } : {}),
          ...(timezone !== c.timezone ? { timezone } : {}),
        };
        if (Object.keys(patch).length) await save(patch);
      }}
    >
      <Field id="set-date-format" label="Date format" className="max-w-xs">
        <Select id="set-date-format" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}>
          {DATE_FORMATS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.example}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="set-timezone" label="Time zone" className="max-w-xs">
        <Select id="set-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {timezoneChoices(c.timezone).map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </Select>
      </Field>
    </SectionEditor>
  );
}
