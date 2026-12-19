import { useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { FORM_STYLE_KEYS, formStyleQueries, fss, type FormStyleSummary } from '@/data/form-styles';
import { useIsSampleData } from '@/data/use-sample-data';
import { ConfirmDialog } from '@/features/banking/rules/ConfirmDialog';
import { errorMessage } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import { FORM_TYPES, formTypeLabel, styleAbilities } from './form-style-logic';

/** Gear → Custom form styles: the styles of every form type, which one is the default, and New style. */
export function FormStylesPage() {
  const list = useQuery(formStyleQueries.list());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const sample = useIsSampleData();
  const { edit } = styleAbilities(useCan());
  const [type, setType] = useState('all');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<FormStyleSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const order = (r: string) => FORM_TYPES.findIndex((t) => t.resource === r);
  const rows = useMemo(
    () =>
      (list.data ?? [])
        .filter((s) => type === 'all' || s.resource === type)
        .sort(
          (a, b) =>
            order(a.resource) - order(b.resource) ||
            Number(b.predefined) - Number(a.predefined) ||
            a.name.localeCompare(b.name),
        ),
    [list.data, type],
  );

  const refresh = () => queryClient.invalidateQueries({ queryKey: FORM_STYLE_KEYS.all });
  const makeDefault = async (s: FormStyleSummary) => {
    setError(null);
    try {
      await fss().makeDefault(s.id);
      toast(`${s.name} is now the default ${formTypeLabel(s.resource).toLowerCase()} style.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      await refresh();
    }
  };
  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError(null);
    try {
      await fss().remove(deleting.id);
      toast(`${deleting.name} deleted.`);
      setDeleting(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Custom form styles {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {edit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="primary">
                New style <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {FORM_TYPES.map((t) => (
                <DropdownMenuItem
                  key={t.resource}
                  onSelect={() => void navigate({ to: '/settings/forms/new', search: { type: t.resource } })}
                >
                  {t.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        A style sets the logo, colours and printed fields of a form. Each form type uses its default style
        when it is printed, saved as a PDF or emailed.
      </p>
      <div className="mt-4">
        <Select
          aria-label="Form type"
          className="w-48"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="all">All form types</option>
          {FORM_TYPES.map((t) => (
            <option key={t.resource} value={t.resource}>
              {t.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="mt-3 max-w-xl">
        <FormAlert>{error}</FormAlert>
      </div>

      {list.isError ? (
        <LoadError className="mt-6" error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading label="Loading form styles…" />
      ) : (
        <div className="mt-3 relative overflow-x-auto rounded-md border border-border bg-surface">
          <table className="w-full min-w-[760px] border-collapse text-sm" aria-label="Form styles">
            <thead>
              <tr className="border-b border-border bg-surface-2 text-left text-xs font-semibold uppercase tracking-wide text-muted">
                <th className="h-9 px-3">Name</th>
                <th className="px-3">Form type</th>
                <th className="px-3">Default</th>
                <th className="w-40 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-2">{s.name}</td>
                  <td className="px-3">{formTypeLabel(s.resource)}</td>
                  <td className="px-3">{s.isDefault ? <Badge tone="positive">Default</Badge> : null}</td>
                  <td className="px-3 text-right">
                    <div className="inline-flex items-center">
                      <Link
                        to="/settings/forms/$id"
                        params={{ id: s.id }}
                        className="text-sm font-medium text-primary hover:underline"
                        aria-label={`${edit ? 'Edit' : 'View'} ${s.name} (${formTypeLabel(s.resource)})`}
                      >
                        {edit ? 'Edit' : 'View'}
                      </Link>
                      {edit && (!s.isDefault || !s.predefined) ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            className="ml-1 rounded-sm p-1 text-muted hover:bg-surface-hover"
                            aria-label={`More actions for ${s.name} (${formTypeLabel(s.resource)})`}
                          >
                            <ChevronDown className="size-4" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {!s.isDefault ? (
                              <DropdownMenuItem onSelect={() => void makeDefault(s)}>
                                Make default
                              </DropdownMenuItem>
                            ) : null}
                            {!s.predefined ? (
                              <DropdownMenuItem onSelect={() => setDeleting(s)}>Delete</DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? 'this style'}?`}
        message={
          deleting?.isDefault
            ? 'This is the default style. Forms of this type go back to the Standard style.'
            : 'Forms that used this style go back to the default style.'
        }
        confirmLabel="Delete style"
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
