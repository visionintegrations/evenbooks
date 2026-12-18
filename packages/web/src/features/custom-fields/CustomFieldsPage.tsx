import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api/errors';
import { confirmDiscard, useSettingsDirty } from '@/features/settings/SettingsChrome';
import { useCan } from '@/lib/permissions';
import {
  DATA_TYPE_LABELS,
  MAX_ACTIVE_FIELDS,
  TARGET_GROUPS,
  draftFromField,
  draftToInput,
  emptyDraft,
  printSummary,
  usedForSummary,
  type DraftErrors,
  type FieldDraft,
} from './logic';
import { CF_KEY, cfq, cfs } from './queries';
import type { CustomField, CustomFieldDataType } from './types';

/** The role ability (under Preferences) that lets a user add, edit and deactivate custom fields. */
const MANAGE_CUSTOM_FIELDS = 'manage-custom-fields';

/** Gear → Custom fields: the list and the Add/Edit field drawer (M7.4a). */
export function CustomFieldsPage() {
  const list = useQuery(cfq.list());
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<CustomField | 'new' | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  // Hidden, not just disabled, for roles that can't manage fields; the engine still checks every request.
  const canManage = useCan()('Preferences', MANAGE_CUSTOM_FIELDS);

  const toggle = useMutation({
    mutationFn: (f: CustomField) => cfs().setActive(f.id, !f.active),
    onSuccess: (f) => {
      toast(f.active ? `${f.name} is active again.` : `${f.name} is now inactive.`);
      return queryClient.invalidateQueries({ queryKey: CF_KEY });
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const fields = list.data ?? [];
  const activeCount = fields.filter((f) => f.active).length;
  const shown = showInactive ? fields : fields.filter((f) => f.active);

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">Custom fields</h1>
        {canManage ? (
          <Button
            variant="primary"
            onClick={() => setEditing('new')}
            disabled={activeCount >= MAX_ACTIVE_FIELDS}
          >
            Add field
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-muted">
        Track extra details on customers, vendors, products and forms. You can have up to {MAX_ACTIVE_FIELDS}{' '}
        active fields ({activeCount} in use). Custom fields never change your books.
      </p>
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading custom fields…" />
      ) : (
        <>
          <label className="mt-4 flex items-center gap-2 text-sm">
            <Checkbox checked={showInactive} onCheckedChange={(v) => setShowInactive(v === true)} />
            Include inactive
          </label>
          <table className="mt-3 w-full text-sm">
            <thead className="border-b border-border text-left text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Name</th>
                <th className="py-2 pr-3 font-medium">Type</th>
                <th className="py-2 pr-3 font-medium">Used for</th>
                <th className="py-2 pr-3 font-medium">Print on form</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted">
                    No custom fields yet. Add one to start tracking your own details.
                  </td>
                </tr>
              ) : (
                shown.map((f) => (
                  <tr key={f.id} className="border-b border-border">
                    <td className="py-2 pr-3 font-medium">{f.name}</td>
                    <td className="py-2 pr-3">{DATA_TYPE_LABELS[f.dataType]}</td>
                    <td className="py-2 pr-3">{usedForSummary(f.targets)}</td>
                    <td className="py-2 pr-3">{printSummary(f.targets)}</td>
                    <td className="py-2 pr-3">
                      {f.active ? <Badge tone="positive">Active</Badge> : <Badge>Inactive</Badge>}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {canManage ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setEditing(f)}>
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={toggle.isPending || (!f.active && activeCount >= MAX_ACTIVE_FIELDS)}
                            onClick={() => toggle.mutate(f)}
                          >
                            {f.active ? 'Make inactive' : 'Make active'}
                          </Button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </>
      )}
      {editing !== null ? (
        <FieldDrawer
          key={editing === 'new' ? 'new' : editing.id}
          field={editing === 'new' ? null : editing}
          existing={fields}
          onDone={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function FieldDrawer({
  field,
  existing,
  onDone,
}: {
  field: CustomField | null;
  existing: CustomField[];
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<FieldDraft>(() => (field ? draftFromField(field) : emptyDraft()));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const initial = useRef(JSON.stringify(draft));
  const [saved, setSaved] = useState(false);
  const dirty = !saved && JSON.stringify(draft) !== initial.current;
  useSettingsDirty(dirty);
  const cancel = () => {
    if (confirmDiscard(dirty)) onDone();
  };

  const save = useMutation({
    mutationFn: async () => {
      const res = draftToInput(draft, existing, field?.id);
      if ('errors' in res) {
        setErrors(res.errors);
        return null;
      }
      setErrors({});
      return field ? cfs().edit(field.id, res.input) : cfs().create(res.input);
    },
    onSuccess: async (result) => {
      if (!result) return;
      setSaved(true);
      toast(`${result.name} saved.`);
      await queryClient.invalidateQueries({ queryKey: CF_KEY });
      onDone();
    },
    onError: (err) => setServerError(errorMessage(err)),
  });

  const setTarget = (type: string, patch: Partial<{ on: boolean; print: boolean }>) =>
    setDraft((d) => {
      const cur = d.targets[type as keyof FieldDraft['targets']] ?? { on: false, print: false };
      return { ...d, targets: { ...d.targets, [type]: { ...cur, ...patch } } };
    });

  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <SheetContent title={field ? 'Edit custom field' : 'Add custom field'} className="w-[min(460px,94vw)]">
        <form
          className="flex flex-1 flex-col gap-4 overflow-y-auto p-4"
          onSubmit={(e) => {
            e.preventDefault();
            setServerError(null);
            save.mutate();
          }}
        >
          {serverError ? <FormAlert>{serverError}</FormAlert> : null}
          <div>
            <Label htmlFor="cf-name">Name</Label>
            <Input
              id="cf-name"
              maxLength={60}
              value={draft.name}
              aria-invalid={Boolean(errors.name)}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            {errors.name ? <p className="mt-1 text-xs text-danger">{errors.name}</p> : null}
          </div>
          <div>
            <Label htmlFor="cf-type">Data type</Label>
            <Select
              id="cf-type"
              value={draft.dataType}
              disabled={field?.typeLocked}
              onChange={(e) => setDraft({ ...draft, dataType: e.target.value as CustomFieldDataType })}
            >
              {Object.entries(DATA_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
            {field?.typeLocked ? (
              <p className="mt-1 text-xs text-muted">Records already use this field, so its type is fixed.</p>
            ) : null}
          </div>
          {draft.dataType === 'dropdown' ? (
            <div>
              <Label htmlFor="cf-options">Choices (one per line)</Label>
              <Textarea
                id="cf-options"
                rows={5}
                value={draft.optionsText}
                aria-invalid={Boolean(errors.options)}
                onChange={(e) => setDraft({ ...draft, optionsText: e.target.value })}
              />
              {errors.options ? <p className="mt-1 text-xs text-danger">{errors.options}</p> : null}
            </div>
          ) : null}
          <fieldset>
            <legend className="text-sm font-semibold">Used for</legend>
            {errors.targets ? <p className="mt-1 text-xs text-danger">{errors.targets}</p> : null}
            {TARGET_GROUPS.map((g) => (
              <div key={g.label} className="mt-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted">{g.label}</p>
                {g.items.map((i) => {
                  const t = draft.targets[i.type];
                  return (
                    <div key={i.type} className="mt-1.5 flex items-center gap-2 text-sm">
                      <label className="flex flex-1 items-center gap-2">
                        <Checkbox
                          checked={Boolean(t?.on)}
                          onCheckedChange={(v) => setTarget(i.type, { on: v === true })}
                        />
                        {i.label}
                      </label>
                      {i.form && t?.on ? (
                        <label className="flex items-center gap-2 text-xs text-muted">
                          <Checkbox
                            checked={Boolean(t?.print)}
                            onCheckedChange={(v) => setTarget(i.type, { print: v === true })}
                          />
                          Print on form
                        </label>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ))}
            <p className="mt-3 text-xs text-muted">
              Printing on PDFs is not available yet; the choice is kept for when it is.
            </p>
          </fieldset>
          <div className="mt-auto flex justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </SheetContent>
    </Dialog>
  );
}
