/**
 * Settings → Sales → Custom transaction numbers and Messages (G39): number prefix, next number and default
 * notes for invoices, estimates, sales receipts and credit memos. Each form type has its own engine settings group
 * (`sales_invoices`, `sales_estimates`, `sales_receipts`, `credit_note`); the new-form screens read them through
 * `nextDocNumber` and `defaultDocMessage`.
 */
import { useSettingsAccess } from '@/lib/permissions';
import { Fragment, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Textarea } from '@/components/ui/input';
import { ds } from '@/data/source';
import type { Preferences } from '@/data/types';
import {
  changedPreferences,
  invoiceNumberingErrors,
  numberingForm,
  numberingLabel,
  numberingPatch,
  SALES_DOC_KINDS,
  SALES_DOC_PREFS,
  type InvoiceNumberingForm,
  type SalesDocKind,
} from './settings-model';
import { SectionEditor, SettingRow, SettingsSection } from './SettingsSection';
import { AppName } from '@/components/brand/AppName';

function useSavePreferences(current: Preferences) {
  const queryClient = useQueryClient();
  return async (next: Partial<Preferences>) => {
    const patch = changedPreferences(current, next);
    if (Object.keys(patch).length) await ds().savePreferences(patch);
    await queryClient.invalidateQueries({ queryKey: ['settings'] });
  };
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
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function SalesNumberingSection({ p }: { p: Preferences }) {
  const { accounting } = useSettingsAccess();
  return (
    <SettingsSection
      id="sales-numbers"
      title="Custom transaction numbers"
      read={
        <>
          {SALES_DOC_KINDS.map((kind) => (
            <SettingRow key={kind} label={SALES_DOC_PREFS[kind].plural}>
              {numberingLabel(p, kind)}
            </SettingRow>
          ))}
        </>
      }
      editor={accounting ? (close) => <NumberingEditor p={p} close={close} /> : undefined}
    />
  );
}

function NumberingEditor({ p, close }: { p: Preferences; close: () => void }) {
  const save = useSavePreferences(p);
  const [forms, setForms] = useState(
    () =>
      Object.fromEntries(SALES_DOC_KINDS.map((k) => [k, numberingForm(p, k)])) as Record<
        SalesDocKind,
        InvoiceNumberingForm
      >,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (kind: SalesDocKind, change: Partial<InvoiceNumberingForm>) =>
    setForms((cur) => ({ ...cur, [kind]: { ...cur[kind], ...change } }));
  return (
    <SectionEditor
      label="Custom transaction numbers"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const errs: Record<string, string> = {};
        for (const kind of SALES_DOC_KINDS) {
          const e = invoiceNumberingErrors(forms[kind]);
          if (e.nextNumber) errs[`${kind}.nextNumber`] = e.nextNumber;
        }
        if (Object.keys(errs).length) return errs;
        await save(Object.assign({}, ...SALES_DOC_KINDS.map((k) => numberingPatch(forms[k], k))));
      }}
    >
      <p className="text-sm text-muted">
        Leave a box clear and <AppName /> numbers that form for you, starting from the next number. Tick it to
        type each number yourself.
      </p>
      {SALES_DOC_KINDS.map((kind) => {
        const d = SALES_DOC_PREFS[kind];
        const f = forms[kind];
        const nounCap = capitalise(d.noun);
        return (
          <fieldset key={kind} className="space-y-2">
            <legend className="text-sm font-semibold">{d.plural}</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={f.custom}
                onCheckedChange={(v) => set(kind, { custom: v === true })}
                aria-label={`Custom ${d.noun} numbers`}
              />
              Custom {d.noun} numbers (you enter each {d.noun} number)
            </label>
            {!f.custom ? (
              <div className="flex gap-3">
                <Field id={`set-${d.idPart}-prefix`} label={`${nounCap} no. prefix`} className="w-40">
                  <Input
                    id={`set-${d.idPart}-prefix`}
                    value={f.prefix}
                    onChange={(e) => set(kind, { prefix: e.target.value })}
                  />
                </Field>
                <Field
                  id={`set-${d.idPart}-next`}
                  label={`Next ${d.noun} no.`}
                  error={errors[`${kind}.nextNumber`]}
                  className="w-40"
                >
                  <Input
                    id={`set-${d.idPart}-next`}
                    value={f.nextNumber}
                    aria-invalid={Boolean(errors[`${kind}.nextNumber`])}
                    aria-describedby={errors[`${kind}.nextNumber`] ? `set-${d.idPart}-next-error` : undefined}
                    onChange={(e) => set(kind, { nextNumber: e.target.value })}
                  />
                </Field>
              </div>
            ) : null}
          </fieldset>
        );
      })}
    </SectionEditor>
  );
}

export function SalesMessagesSection({ p }: { p: Preferences }) {
  const { accounting } = useSettingsAccess();
  return (
    <SettingsSection
      id="sales-messages"
      title="Messages"
      read={
        <>
          {SALES_DOC_KINDS.map((kind) => {
            const d = SALES_DOC_PREFS[kind];
            return (
              <Fragment key={kind}>
                <SettingRow label={`Default message shown on ${d.noun}`}>{p[d.message]}</SettingRow>
                <SettingRow label={`Terms and conditions on ${d.noun}`}>{p[d.terms]}</SettingRow>
              </Fragment>
            );
          })}
        </>
      }
      editor={accounting ? (close) => <MessagesEditor p={p} close={close} /> : undefined}
    />
  );
}

function MessagesEditor({ p, close }: { p: Preferences; close: () => void }) {
  const save = useSavePreferences(p);
  const [values, setValues] = useState(
    () =>
      Object.fromEntries(
        SALES_DOC_KINDS.map((k) => [
          k,
          { message: p[SALES_DOC_PREFS[k].message], terms: p[SALES_DOC_PREFS[k].terms] },
        ]),
      ) as Record<SalesDocKind, { message: string; terms: string }>,
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (kind: SalesDocKind, change: Partial<{ message: string; terms: string }>) =>
    setValues((cur) => ({ ...cur, [kind]: { ...cur[kind], ...change } }));
  return (
    <SectionEditor
      label="Messages"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={() =>
        save(
          Object.fromEntries(
            SALES_DOC_KINDS.flatMap((k) => [
              [SALES_DOC_PREFS[k].message, values[k].message.trim()],
              [SALES_DOC_PREFS[k].terms, values[k].terms.trim()],
            ]),
          ) as Partial<Preferences>,
        )
      }
    >
      <p className="text-sm text-muted">
        New forms start with these words. You can still change them on each form.
      </p>
      {SALES_DOC_KINDS.map((kind) => {
        const d = SALES_DOC_PREFS[kind];
        return (
          <fieldset key={kind} className="space-y-2">
            <legend className="text-sm font-semibold">{d.plural}</legend>
            <Field
              id={`set-${d.idPart}-message`}
              label={`Default message shown on ${d.noun}`}
              className="max-w-xl"
            >
              <Textarea
                id={`set-${d.idPart}-message`}
                rows={3}
                value={values[kind].message}
                onChange={(e) => set(kind, { message: e.target.value })}
              />
            </Field>
            <Field id={`set-${d.idPart}-tc`} label={`Terms and conditions on ${d.noun}`} className="max-w-xl">
              <Textarea
                id={`set-${d.idPart}-tc`}
                rows={3}
                value={values[kind].terms}
                onChange={(e) => set(kind, { terms: e.target.value })}
              />
            </Field>
          </fieldset>
        );
      })}
    </SectionEditor>
  );
}
