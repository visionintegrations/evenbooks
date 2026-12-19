import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Palette, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { att, attachmentQueries } from '@/data/attachments';
import {
  FORM_STYLE_KEYS,
  formStyleQueries,
  fss,
  type FormStyle,
  type FormStyleAttributes,
  type FormStyleResource,
} from '@/data/form-styles';
import { useIsSampleData } from '@/data/use-sample-data';
import { FieldError } from '@/features/expenses/purchase-form';
import { useClose } from '@/features/money/MoneyFormShell';
import { errorMessage } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import { useInFlight } from '@/lib/use-in-flight';
import {
  fieldGroups,
  formTypeLabel,
  isFormStyleResource,
  logoProblem,
  MAX_LABEL,
  normaliseHex,
  startingAttributes,
  styleAbilities,
  styleProblems,
  SWATCHES,
  withDefaults,
} from './form-style-logic';

/**
 * `/settings/forms/new?type=` and `/settings/forms/$id` (`$id = default` with `?type=` opens the default style of
 * that form type: the invoice and estimate footers' Customize).
 */
export function FormStyleEditorPage() {
  const { id } = useParams({ strict: false }) as { id?: string };
  const search = useSearch({ strict: false }) as { type?: string };
  const type: FormStyleResource = isFormStyleResource(search.type) ? search.type : 'SaleInvoice';
  const list = useQuery({ ...formStyleQueries.list(), enabled: !id || id === 'default' });
  const fromList =
    id && id !== 'default' ? id : list.data?.find((s) => s.resource === type && s.isDefault)?.id;
  const style = useQuery({ ...formStyleQueries.one(fromList ?? ''), enabled: Boolean(fromList) });

  const failed = list.error ?? style.error;
  if (failed)
    return (
      <LoadError
        className="mt-10"
        error={failed}
        onRetry={() => {
          void list.refetch();
          void style.refetch();
        }}
      />
    );
  const needList = !id || id === 'default';
  if ((needList && !list.data) || (fromList && !style.data)) return <Loading label="Loading form style…" />;
  if (!id) {
    // New: start from the form type's default style.
    const base = style.data && style.data.resource === type ? style.data.attributes : {};
    return <StyleEditor key={`new-${type}`} resource={type} initial={startingAttributes(type, base)} />;
  }
  if (!style.data)
    return <LoadError className="mt-10" error={new Error('No style was found for this form.')} />;
  const s = style.data;
  const resource: FormStyleResource = isFormStyleResource(s.resource) ? s.resource : 'SaleInvoice';
  return (
    <StyleEditor key={s.id} resource={resource} style={s} initial={withDefaults(resource, s.attributes)} />
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function StyleEditor({
  resource,
  style,
  initial,
}: {
  resource: FormStyleResource;
  style?: FormStyle;
  initial: FormStyleAttributes;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sample = useIsSampleData();
  const back = useClose('/settings/forms');
  const { edit } = styleAbilities(useCan());
  const storage = useQuery(attachmentQueries.status());
  const noStorage = storage.data?.configured === false;

  const [name, setName] = useState(style?.name ?? `My ${formTypeLabel(resource).toLowerCase()} style`);
  const [attrs, setAttrs] = useState<FormStyleAttributes>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [localLogo, setLocalLogo] = useState<string | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => (localLogo ? URL.revokeObjectURL(localLogo) : undefined), [localLogo]);

  const set = (key: string, value: string | boolean) => {
    setAttrs((a) => ({ ...a, [key]: value }));
    setDirty(true);
    setErrors(({ [key]: _gone, ...rest }) => rest);
  };

  // Live preview: the engine renders the paper template; shown only in a sandboxed iframe (no scripts).
  const previewAttrs = useDebounced(attrs, 400);
  const preview = useQuery({
    queryKey: ['form-styles', 'preview', resource, JSON.stringify(previewAttrs), sample],
    queryFn: () => fss().preview(resource, previewAttrs),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });

  const groups = useMemo(() => fieldGroups(resource), [resource]);
  const savedLogo =
    attrs.companyLogoKey && style?.attributes.companyLogoKey === attrs.companyLogoKey ? style.logoUri : null;
  const logoSrc = localLogo ?? savedLogo;

  const uploadLogo = async (file: File) => {
    setLogoError(null);
    const p = logoProblem(file);
    if (p) return setLogoError(p);
    setLogoBusy(true);
    try {
      const f = await att().upload(file);
      set('companyLogoKey', f.key);
      set('showCompanyLogo', true);
      setLocalLogo(URL.createObjectURL(file));
    } catch (err) {
      setLogoError(errorMessage(err));
    } finally {
      setLogoBusy(false);
    }
  };

  const close = () => {
    if (dirty && !window.confirm('You have unsaved changes. Leave without saving?')) return;
    back();
  };

  const inFlight = useInFlight();
  const save = inFlight(async (makeDefault: boolean) => {
    setServerError(null);
    const clean: FormStyleAttributes = {
      ...attrs,
      primaryColor: normaliseHex(String(attrs.primaryColor)) ?? '',
      secondaryColor: normaliseHex(String(attrs.secondaryColor)) ?? '',
    };
    const errs = styleProblems({ name, attributes: attrs });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      let id = style?.id;
      if (id) await fss().update(id, { name, attributes: clean });
      else id = await fss().create({ name, resource, attributes: clean });
      if (makeDefault && id) await fss().makeDefault(id);
      await queryClient.invalidateQueries({ queryKey: FORM_STYLE_KEYS.all });
      setDirty(false);
      toast(
        `${name.trim()} saved${makeDefault ? ' and made the default' : ''}.${sample ? ' Sample data: nothing was sent to the server.' : ''}`,
      );
      void navigate({ to: '/settings/forms', replace: true });
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  });

  const colourField = (key: 'primaryColor' | 'secondaryColor', label: string) => (
    <div>
      <Label htmlFor={`fs-${key}`}>{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${label} presets`}>
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            disabled={!edit}
            aria-label={`${label} ${c}`}
            aria-pressed={attrs[key] === c}
            className="size-6 rounded-full border border-border-strong aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:ring-offset-1"
            // Swatch fills are the user's chosen print colours, not UI tokens.
            style={{ backgroundColor: c }}
            onClick={() => set(key, c)}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Input
          id={`fs-${key}`}
          className="w-32"
          placeholder="Company colour"
          disabled={!edit}
          value={String(attrs[key] ?? '')}
          aria-invalid={Boolean(errors[key]) || undefined}
          onChange={(e) => set(key, e.target.value)}
        />
        {attrs[key] ? (
          <Button variant="link" disabled={!edit} onClick={() => set(key, '')}>
            Use company colour
          </Button>
        ) : null}
      </div>
      <FieldError>{errors[key]}</FieldError>
    </div>
  );

  return (
    <form
      className="flex h-full flex-col bg-bg"
      aria-label="Custom form style"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <Palette className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">Custom form style · {formTypeLabel(resource)}</h1>
        {style?.isDefault ? <Badge tone="positive">Default</Badge> : null}
        {sample ? <Badge tone="warning">Sample data</Badge> : null}
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[420px_1fr]">
        <div className="min-h-0 overflow-y-auto border-r border-border bg-surface px-5 py-4">
          <Label htmlFor="fs-name">Style name</Label>
          <Input
            id="fs-name"
            value={name}
            disabled={!edit}
            aria-invalid={Boolean(errors.name) || undefined}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
          <FieldError>{errors.name}</FieldError>

          <Tabs defaultValue="design" className="mt-4">
            <TabsList>
              <TabsTrigger value="design">Design</TabsTrigger>
              <TabsTrigger value="content">Content</TabsTrigger>
            </TabsList>
            <TabsContent value="design" className="space-y-5 pt-4">
              <section aria-label="Logo">
                <h2 className="text-sm font-semibold">Logo</h2>
                <div className="mt-2 flex items-center gap-3">
                  <div className="flex size-20 items-center justify-center overflow-hidden rounded-md border border-dashed border-border-strong bg-surface-2">
                    {logoSrc ? (
                      <img src={logoSrc} alt="Logo" className="max-h-full max-w-full object-contain" />
                    ) : (
                      <span className="text-xs text-muted">No logo</span>
                    )}
                  </div>
                  <div className="flex flex-col items-start gap-1">
                    <Button
                      variant="secondary"
                      disabled={!edit || noStorage || logoBusy}
                      onClick={() => logoInput.current?.click()}
                    >
                      {logoBusy ? 'Uploading…' : attrs.companyLogoKey ? 'Change logo' : 'Add logo'}
                    </Button>
                    {attrs.companyLogoKey ? (
                      <Button
                        variant="link"
                        disabled={!edit}
                        onClick={() => {
                          set('companyLogoKey', '');
                          setLocalLogo(null);
                        }}
                      >
                        Remove logo
                      </Button>
                    ) : null}
                  </div>
                  <input
                    ref={logoInput}
                    type="file"
                    accept="image/png,image/jpeg,image/svg+xml"
                    className="sr-only"
                    aria-label="Upload logo"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void uploadLogo(file);
                    }}
                  />
                </div>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={attrs.showCompanyLogo !== false}
                    disabled={!edit}
                    onCheckedChange={(v) => set('showCompanyLogo', v === true)}
                    aria-label="Print the logo"
                  />
                  Print the logo
                </label>
                {noStorage ? (
                  <p className="mt-1 text-xs text-muted" role="note">
                    File storage is not set up on this server, so logos can’t be uploaded. Colours and fields
                    still work.
                  </p>
                ) : null}
                {localLogo ? (
                  <p className="mt-1 text-xs text-muted" role="note">
                    The preview shows the new logo once the style is saved.
                  </p>
                ) : null}
                <FieldError>{logoError ?? undefined}</FieldError>
              </section>
              {colourField('primaryColor', 'Main colour')}
              {colourField('secondaryColor', 'Accent colour')}
            </TabsContent>
            <TabsContent value="content" className="space-y-5 pt-4">
              {groups.map((g) => (
                <section key={g.group} aria-label={g.group}>
                  <h2 className="text-sm font-semibold">{g.group}</h2>
                  <ul className="mt-2 space-y-2">
                    {g.fields.map((field) => (
                      <li key={field.name} className="grid grid-cols-[1fr_170px] items-center gap-2">
                        {field.show ? (
                          <label className="flex items-center gap-2 text-sm">
                            <Checkbox
                              checked={attrs[field.show] !== false}
                              disabled={!edit}
                              aria-label={`Print ${field.name}`}
                              onCheckedChange={(v) => set(field.show!, v === true)}
                            />
                            {field.name}
                          </label>
                        ) : (
                          <span className="pl-6 text-sm">{field.name}</span>
                        )}
                        {field.label ? (
                          <div>
                            <Input
                              aria-label={`Label for ${field.name}`}
                              maxLength={MAX_LABEL}
                              disabled={!edit || (field.show ? attrs[field.show] === false : false)}
                              value={String(attrs[field.label] ?? '')}
                              placeholder={field.defaultLabel}
                              onChange={(e) => set(field.label!, e.target.value)}
                            />
                            <FieldError>{errors[field.label]}</FieldError>
                          </div>
                        ) : (
                          <span />
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </TabsContent>
          </Tabs>
          <div className="mt-4">
            <FormAlert>{serverError}</FormAlert>
          </div>
        </div>

        <div className="flex min-h-0 flex-col bg-surface-2 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm text-muted">
            <span className="font-semibold text-fg">Preview</span>
            <span>Sample lines; your company details.</span>
            {preview.isFetching ? <span aria-live="polite">Updating…</span> : null}
          </div>
          {preview.isError ? (
            <p role="alert" className="text-sm text-danger">
              The preview could not be shown: {errorMessage(preview.error)}
            </p>
          ) : null}
          <iframe
            title="Form preview"
            sandbox=""
            srcDoc={preview.data ?? ''}
            className="min-h-[600px] w-full flex-1 rounded-md border border-border bg-surface"
          />
        </div>
      </div>

      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          {edit ? 'Cancel' : 'Close'}
        </Button>
        {edit ? (
          <div className="ml-auto flex gap-2">
            {!style?.isDefault ? (
              <Button variant="footer" onClick={() => void save(true)} disabled={saving}>
                Save and make default
              </Button>
            ) : null}
            <Button variant="footer-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        ) : null}
      </div>
    </form>
  );
}
