/**
 * Settings section (spec §7): values read-only with a pencil; clicking it turns the section into an inline editor
 * with Save/Cancel. Only one section edits at a time (`SettingsEditProvider`).
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormAlert } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { useIsSampleData } from '@/data/use-sample-data';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { useSettingsDirty } from './SettingsChrome';

interface EditState {
  editing: string | null;
  setEditing: (id: string | null) => void;
}

const EditContext = createContext<EditState>({ editing: null, setEditing: () => {} });

export function SettingsEditProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState<string | null>(null);
  return <EditContext.Provider value={{ editing, setEditing }}>{children}</EditContext.Provider>;
}

export const useSettingsEdit = () => useContext(EditContext);

/** One label/value line in read mode. */
export function SettingRow({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(160px,240px)_1fr] gap-4 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="whitespace-pre-line">{children === '' || children == null ? '—' : children}</dd>
    </div>
  );
}

/** A setting Evenbooks does not support yet: shown so the layout matches, clearly disabled. */
export function UnavailableRow({ label, note = 'Not available yet' }: { label: string; note?: string }) {
  return (
    <div
      className="grid grid-cols-[minmax(160px,240px)_1fr] gap-4 py-1.5 text-sm text-subtle"
      aria-disabled="true"
    >
      <dt>{label}</dt>
      <dd className="italic">{note}</dd>
    </div>
  );
}

export function SettingsSection({
  id,
  title,
  read,
  editor,
  disabledNote,
}: {
  id: string;
  title: string;
  /** Read-mode content (rows). */
  read: ReactNode;
  /** Inline editor; omit for a read-only section. `close` leaves edit mode. */
  editor?: (close: () => void) => ReactNode;
  /** The whole section is unavailable (e.g. a server module is missing): shown greyed with this note. */
  disabledNote?: string;
}) {
  const { editing, setEditing } = useSettingsEdit();
  const isEditing = editing === id;
  const canEdit = Boolean(editor) && !disabledNote;
  return (
    <section
      aria-label={title}
      className={cn(
        'border-b border-border px-5 py-4 last:border-b-0',
        isEditing && 'bg-surface-2',
        disabledNote && 'text-subtle',
      )}
    >
      <div className="flex items-start gap-4">
        <h3 className="w-48 shrink-0 pt-1.5 text-sm font-semibold">{title}</h3>
        <div className="min-w-0 flex-1">
          {isEditing && editor ? (
            editor(() => setEditing(null))
          ) : (
            <>
              <dl>{read}</dl>
              {disabledNote ? <p className="mt-1 text-xs italic">{disabledNote}</p> : null}
            </>
          )}
        </div>
        {canEdit && !isEditing ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Edit ${title}`}
            disabled={editing !== null}
            onClick={() => setEditing(id)}
          >
            <Pencil />
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Inline editor body: fields, a form-level error and Save/Cancel. `onSave` returns field errors (blocking) or
 * nothing; a thrown error is shown in the alert and keeps the editor open.
 */
export function SectionEditor({
  label,
  onSave,
  close,
  children,
  errors,
  setErrors,
}: {
  label: string;
  onSave: () => Promise<Record<string, string> | void>;
  close: () => void;
  children: ReactNode;
  errors: Record<string, string>;
  setErrors: (e: Record<string, string>) => void;
}) {
  const toast = useToast();
  const sample = useIsSampleData();
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // Any edit inside the form counts as unsaved until it is saved or cancelled (leaving then warns first).
  const [touched, setTouched] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const baseline = useRef<string | null>(null);
  useEffect(() => {
    baseline.current = formState(formRef.current);
  }, []);
  // Typing and then putting the value back is not an unsaved change.
  const check = () =>
    setTouched(baseline.current === null || formState(formRef.current) !== baseline.current);
  useSettingsDirty(touched);
  return (
    <form
      ref={formRef}
      aria-label={label}
      noValidate
      onInput={check}
      onChange={check}
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setServerError(null);
        setSaving(true);
        try {
          const errs = await onSave();
          if (errs && Object.keys(errs).length) {
            setErrors(errs);
            return;
          }
          setTouched(false);
          toast(`Settings saved.${sample ? ' Sample data: nothing was sent to the server.' : ''}`);
          close();
        } catch (err) {
          if (err instanceof ApiError) setErrors(err.fieldErrors);
          setServerError(errorMessage(err));
        } finally {
          setSaving(false);
        }
      }}
    >
      {children}
      {Object.keys(errors).length === 0 ? null : (
        <p className="sr-only" role="alert">
          {Object.values(errors).join('. ')}
        </p>
      )}
      <FormAlert>{serverError}</FormAlert>
      <div className="flex gap-2">
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** What the user can see in a form: every control's value or checked state, in order. */
function formState(form: HTMLFormElement | null): string | null {
  if (!form) return null;
  return JSON.stringify(
    Array.from(form.elements)
      .filter((el) => el.getAttribute('aria-hidden') !== 'true')
      .map((el) => {
        const c = el as HTMLInputElement;
        const aria = el.getAttribute('aria-checked');
        if (aria !== null) return aria;
        return c.type === 'checkbox' || c.type === 'radio' ? c.checked : c.value;
      }),
  );
}
