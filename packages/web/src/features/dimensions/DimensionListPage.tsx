import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { listKeys, listsQ } from '@/data/lists/queries';
import { listsDs } from '@/data/lists/source';
import type { DimensionKind, DimensionRow } from '@/data/lists/types';
import { q } from '@/data/queries';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { settingsAccess, useCan, useSettingsAccess } from '@/lib/permissions';
import { dimensionTabs, type DimensionTab } from './dimension-model';

/**
 * Classes and locations (G26, design/m8-p9-small-items.md section 2): add, rename, make inactive and active again.
 * Nothing is deleted: saved transactions keep the class or location they carry.
 */
export function DimensionListPage({ kind }: { kind: DimensionKind }) {
  const settings = useQuery(q.dimensionSettings());
  const tabs = dimensionTabs(settings.data);
  const tab = tabs.find((t) => t.kind === kind)!;
  return (
    <div className="mx-auto max-w-3xl px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Classes and locations</h1>
      <nav className="mt-3 flex gap-1 border-b border-border" aria-label="Lists">
        {tabs.map((t) => (
          <Link
            key={t.kind}
            to={t.to}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
              t.kind === kind ? 'border-primary text-fg' : 'border-transparent text-muted hover:text-fg',
            )}
            aria-current={t.kind === kind ? 'page' : undefined}
          >
            {t.title}
          </Link>
        ))}
      </nav>
      {settings.isError ? (
        <LoadError className="mt-6" error={settings.error} onRetry={() => void settings.refetch()} />
      ) : settings.isPending ? (
        <Loading />
      ) : tab.enabled ? (
        <OptionList tab={tab} />
      ) : (
        <TrackingOff tab={tab} />
      )}
    </div>
  );
}

function TrackingOff({ tab }: { tab: DimensionTab }) {
  const can = useCan();
  return (
    <div className="mt-6 rounded-lg border border-border bg-surface p-5 text-sm" data-testid="tracking-off">
      <p>
        {tab.kind === 'class' ? 'Class' : `${tab.singular}`} tracking is off for this company, so there is no
        list to manage yet.
      </p>
      {settingsAccess(can).accounting ? (
        <Link
          to="/settings"
          search={{ tab: 'advanced' }}
          className="mt-2 inline-block font-medium text-primary hover:underline"
        >
          Turn it on in Settings → Advanced → Categories
        </Link>
      ) : (
        <p className="mt-2 text-muted">Ask an admin to turn it on in Settings.</p>
      )}
    </div>
  );
}

type Editing = { row: DimensionRow | null } | null;

function OptionList({ tab }: { tab: DimensionTab }) {
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useQuery(listsQ.dimensionOptions(tab.kind, showInactive));
  const canEdit = useSettingsAccess().accounting;
  const qc = useQueryClient();
  const toast = useToast();

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: listKeys.dimensionOptions(tab.kind) }),
      qc.invalidateQueries({ queryKey: ['dimensions'] }),
    ]);

  const toggle = useMutation({
    mutationFn: (row: DimensionRow) =>
      listsDs().editDimensionOption(tab.kind, row.id, { active: !row.active }),
    onMutate: () => setError(null),
    onSuccess: async (row) => {
      await refresh();
      toast(`“${row.name}” is now ${row.active ? 'active' : 'inactive'}.`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div className="mt-4">
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={showInactive}
            onCheckedChange={(v) => setShowInactive(v === true)}
            aria-label="Show inactive"
          />
          Show inactive
        </label>
        {canEdit ? (
          <Button variant="primary" className="ml-auto" onClick={() => setEditing({ row: null })}>
            New {tab.singular.toLowerCase()}
          </Button>
        ) : (
          <span className="ml-auto text-sm text-muted">
            Only users who can change settings can edit this list.
          </span>
        )}
      </div>
      {error ? (
        <div className="mt-3">
          <FormAlert>{error}</FormAlert>
        </div>
      ) : null}
      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : list.data.length === 0 ? (
        <p className="mt-6 text-sm text-muted">
          No {tab.title.toLowerCase()} yet.{canEdit ? ` Add one with New ${tab.singular.toLowerCase()}.` : ''}
        </p>
      ) : (
        <table className="mt-3 w-full text-sm" aria-label={tab.title}>
          <thead>
            <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
              <th className="py-2 font-semibold">Name</th>
              <th className="py-2 font-semibold">Status</th>
              {canEdit ? <th className="py-2 text-right font-semibold">Action</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.data.map((row) => (
              <tr key={row.id} className="border-b border-border">
                <td className="py-2">{row.name}</td>
                <td className="py-2">{row.active ? 'Active' : <Badge tone="neutral">Inactive</Badge>}</td>
                {canEdit ? (
                  <td className="py-2 text-right">
                    <Button
                      variant="link"
                      size="sm"
                      aria-label={`Edit ${row.name}`}
                      onClick={() => setEditing({ row })}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="link"
                      size="sm"
                      className="ml-3"
                      disabled={toggle.isPending}
                      aria-label={`${row.active ? 'Make inactive' : 'Make active'}: ${row.name}`}
                      onClick={() => toggle.mutate(row)}
                    >
                      {row.active ? 'Make inactive' : 'Make active'}
                    </Button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing ? (
        <NameDialog
          tab={tab}
          row={editing.row}
          onClose={() => setEditing(null)}
          onSaved={async (row, created) => {
            setEditing(null);
            await refresh();
            toast(created ? `“${row.name}” added.` : `Renamed to “${row.name}”.`);
          }}
        />
      ) : null}
    </div>
  );
}

function NameDialog({
  tab,
  row,
  onClose,
  onSaved,
}: {
  tab: DimensionTab;
  row: DimensionRow | null;
  onClose: () => void;
  onSaved: (row: DimensionRow, created: boolean) => Promise<void>;
}) {
  const [name, setName] = useState(row?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      row
        ? listsDs().editDimensionOption(tab.kind, row.id, { name })
        : listsDs().createDimensionOption(tab.kind, name),
    onMutate: () => setError(null),
    onSuccess: (saved) => onSaved(saved, row === null),
    onError: (err) => setError(errorMessage(err)),
  });
  const title = row ? `Rename ${tab.singular.toLowerCase()}` : `New ${tab.singular.toLowerCase()}`;
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent title={title} className="w-[min(420px,92vw)]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) {
              setError('Enter a name.');
              return;
            }
            save.mutate();
          }}
        >
          <Label htmlFor="dim-name">Name</Label>
          <Input
            id="dim-name"
            autoFocus
            maxLength={255}
            value={name}
            aria-invalid={Boolean(error)}
            onChange={(e) => setName(e.target.value)}
          />
          {error ? (
            <div className="mt-2">
              <FormAlert>{error}</FormAlert>
            </div>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
