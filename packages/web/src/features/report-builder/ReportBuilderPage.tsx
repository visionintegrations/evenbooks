import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, GripVertical, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Label, Select } from '@/components/ui/input';
import { Money } from '@/components/ui/misc';
import { FormAlert, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { PERIOD_PRESETS } from '@/features/reports/periods';
import { formatCell } from '@/features/reports/ReportViewerPage';
import { flattenRows, type ReportTable } from '@/features/reports/report-model';
import { useFiscalStartMonth } from '@/features/reports/use-report-periods';
import {
  OP_LABELS,
  SOURCES,
  builderRowHref,
  chipComplete,
  chipLabel,
  defaultState,
  moveColumn,
  newChipId,
  opsFor,
  setGroupLevel,
  specToState,
  stateToSpec,
  toggleColumn,
} from './logic';
import { rbq, rbs } from './queries';
import type {
  BuilderField,
  BuilderState,
  ExportKind,
  FilterChip,
  FilterOp,
  ReportSpec,
  Source,
} from './types';

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Debounces a value (live preview runs after the user pauses). */
function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Choices for id filters (account, name, class, location) from the lists the app already loads. */
function useIdOptions(field: string | null): Array<{ value: string; label: string }> {
  const accounts = useQuery({ ...q.accounts(), enabled: field === 'account' });
  const customers = useQuery({ ...q.customers(), enabled: field === 'contact' });
  const vendors = useQuery({ ...q.allVendors(), enabled: field === 'contact' });
  const dims = useQuery({ ...q.dimensions(), enabled: field === 'class' || field === 'location' });
  if (field === 'account') return (accounts.data ?? []).map((a) => ({ value: a.id, label: a.name }));
  if (field === 'contact')
    return [...(customers.data ?? []), ...(vendors.data ?? [])].map((c) => ({
      value: c.id,
      label: c.displayName,
    }));
  if (field === 'class')
    return (dims.data?.classes.options ?? []).map((o) => ({ value: o.id, label: o.name }));
  if (field === 'location')
    return (dims.data?.locations.options ?? []).map((o) => ({ value: o.id, label: o.name }));
  return [];
}

/** Reports → Custom reports → Create new report (spec 6.1/6.3): pick columns, filters, groups, sort, pivot; save. */
export function ReportBuilderPage({ savedId }: { savedId?: number }) {
  const saved = useQuery({ ...rbq.saved(savedId ?? 0), enabled: Boolean(savedId) });
  if (savedId && saved.isPending) return <Loading />;
  if (savedId && saved.isError) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-6">
        <FormAlert>{errorMessage(saved.error)}</FormAlert>
      </div>
    );
  }
  return <Builder key={savedId ?? 'new'} savedId={savedId} initial={saved.data} />;
}

function Builder({
  savedId,
  initial,
}: {
  savedId?: number;
  initial?: { name: string; groupId: number | null; shared: boolean; spec: ReportSpec };
}) {
  const [state, setState] = useState<BuilderState>(() =>
    initial?.spec ? specToState(initial.spec) : defaultState(),
  );
  const [saveOpen, setSaveOpen] = useState(false);
  const { startMonth } = useFiscalStartMonth();
  const fields = useQuery(rbq.fields(state.source));
  const set = (patch: Partial<BuilderState>) => setState((s) => ({ ...s, ...patch }));
  const list = useMemo(() => fields.data ?? [], [fields.data]);
  const byKey = useMemo(() => new Map(list.map((f) => [f.key, f])), [list]);

  const spec = useMemo(() => stateToSpec(state, todayIso(), startMonth), [state, startMonth]);
  const debounced = useDebounced(spec);
  const runnable = debounced.pivot ? true : debounced.columns.length > 0;
  const preview = useQuery({ ...rbq.run(debounced), enabled: runnable && fields.isSuccess });
  const toast = useToast();

  const exportAs = async (kind: ExportKind) => {
    try {
      const blob = await rbs().exportFile(spec, kind);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(state.title || 'custom-report').replace(/[^A-Za-z0-9 _-]+/g, '')}.${kind}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast(errorMessage(e));
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-6">
      <Link to="/reports" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ArrowLeft className="size-4" /> Back to report list
      </Link>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{initial?.name ?? 'Create new report'}</h1>
        <div className="flex gap-2">
          <Select
            aria-label="Export"
            value=""
            onChange={(e) => e.target.value && void exportAs(e.target.value as ExportKind)}
          >
            <option value="">Export…</option>
            <option value="pdf">Export to PDF</option>
            <option value="xlsx">Export to Excel</option>
            <option value="csv">Export to CSV</option>
          </Select>
          <Button variant="primary" onClick={() => setSaveOpen(true)}>
            Save customization
          </Button>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[22rem_1fr]">
        <aside
          className="space-y-4 rounded-lg border border-border bg-surface p-4 text-sm"
          aria-label="Report settings"
        >
          <SourceAndPeriod state={state} set={set} setState={setState} />
          {fields.isPending ? <Loading /> : null}
          {fields.isError ? <FormAlert>{errorMessage(fields.error)}</FormAlert> : null}
          {fields.isSuccess ? (
            <>
              {state.pivot ? null : <Columns state={state} set={set} fields={list} byKey={byKey} />}
              <Filters state={state} set={set} fields={list} />
              <Grouping state={state} set={set} fields={list} />
            </>
          ) : null}
        </aside>
        <section className="min-w-0 rounded-lg border border-border bg-surface p-4" aria-label="Preview">
          <Input
            aria-label="Report title"
            placeholder="Report title"
            value={state.title}
            onChange={(e) => set({ title: e.target.value })}
            className="mb-3 max-w-md text-lg font-semibold"
          />
          {!runnable ? (
            <p className="py-8 text-center text-sm text-muted">
              Choose at least one column to see the report.
            </p>
          ) : preview.isPending ? (
            <Loading label="Running report…" />
          ) : preview.isError ? (
            <FormAlert>{errorMessage(preview.error)}</FormAlert>
          ) : (
            <PreviewTable table={preview.data} />
          )}
        </section>
      </div>
      <SaveDialog
        open={saveOpen}
        onOpenChange={setSaveOpen}
        savedId={savedId}
        initial={initial}
        defaultName={state.title}
        spec={spec}
      />
    </div>
  );
}

type SetState = (patch: Partial<BuilderState>) => void;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

function SourceAndPeriod({
  state,
  set,
  setState,
}: {
  state: BuilderState;
  set: SetState;
  setState: (s: BuilderState) => void;
}) {
  return (
    <Section title="Report on">
      <Select
        aria-label="Data source"
        value={state.source}
        onChange={(e) => setState({ ...defaultState(e.target.value as Source), title: state.title })}
      >
        {SOURCES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </Select>
      {state.source === 'transactions' ? (
        <>
          <Label htmlFor="rb-period">Report period</Label>
          <Select id="rb-period" value={state.period} onChange={(e) => set({ period: e.target.value })}>
            {PERIOD_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
          {state.period === 'custom' ? (
            <div className="flex gap-2">
              <Input
                type="date"
                aria-label="From"
                value={state.from}
                onChange={(e) => set({ from: e.target.value })}
              />
              <Input
                type="date"
                aria-label="To"
                value={state.to}
                onChange={(e) => set({ to: e.target.value })}
              />
            </div>
          ) : null}
          <Label htmlFor="rb-basis">Accounting method</Label>
          <Select
            id="rb-basis"
            value={state.basis}
            onChange={(e) => set({ basis: e.target.value as 'accrual' | 'cash' })}
          >
            <option value="accrual">Accrual</option>
            <option value="cash">Cash</option>
          </Select>
        </>
      ) : null}
    </Section>
  );
}

function Columns({
  state,
  set,
  fields,
  byKey,
}: {
  state: BuilderState;
  set: SetState;
  fields: BuilderField[];
  byKey: Map<string, BuilderField>;
}) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const move = (from: number, to: number) => set({ columns: moveColumn(state.columns, from, to) });
  return (
    <Section title="Columns">
      <ol className="space-y-1" aria-label="Selected columns">
        {state.columns.map((key, i) => (
          <li
            key={key}
            draggable
            onDragStart={() => setDragFrom(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragFrom !== null) move(dragFrom, i);
              setDragFrom(null);
            }}
            className="flex items-center gap-1 rounded border border-border px-2 py-1"
            data-testid="rb-column"
          >
            <GripVertical className="size-4 cursor-grab text-subtle" aria-hidden />
            <span className="flex-1">{byKey.get(key)?.label ?? key}</span>
            <button
              type="button"
              aria-label={`Move ${byKey.get(key)?.label ?? key} up`}
              onClick={() => move(i, i - 1)}
            >
              <ArrowUp className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Move ${byKey.get(key)?.label ?? key} down`}
              onClick={() => move(i, i + 1)}
            >
              <ArrowDown className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Remove column ${byKey.get(key)?.label ?? key}`}
              onClick={() => set({ columns: toggleColumn(state.columns, key) })}
            >
              <X className="size-3.5" />
            </button>
          </li>
        ))}
      </ol>
      <Select
        aria-label="Add column"
        value=""
        onChange={(e) => e.target.value && set({ columns: toggleColumn(state.columns, e.target.value) })}
      >
        <option value="">Add column…</option>
        {fields
          .filter((f) => !state.columns.includes(f.key))
          .map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
              {f.custom ? ' (custom field)' : ''}
            </option>
          ))}
      </Select>
    </Section>
  );
}

function Filters({ state, set, fields }: { state: BuilderState; set: SetState; fields: BuilderField[] }) {
  const filterable = fields.filter((f) => f.filterKind !== 'none');
  const [field, setField] = useState('');
  const def = filterable.find((f) => f.key === field) ?? null;
  const ops = def ? opsFor(def) : [];
  const [op, setOp] = useState<FilterOp | ''>('');
  const [value, setValue] = useState<string[]>([]);
  const idOptions = useIdOptions(def?.filterKind === 'ids' ? field : null);
  const choices = def?.filterKind === 'ids' ? idOptions : (def?.options ?? []);
  const names = Object.fromEntries(idOptions.map((o) => [`${field}:${o.value}`, o.label]));
  const [labels, setLabels] = useState<Record<string, string>>({});
  const activeOp = (op || ops[0]) as FilterOp | undefined;

  const draft: FilterChip | null =
    def && activeOp
      ? {
          id: newChipId(),
          field: def.key,
          op: activeOp,
          ...(activeOp === 'in'
            ? { value: def.filterKind === 'ids' ? value.map(Number) : value }
            : activeOp === 'between'
              ? { value: [value[0] ?? '', value[1] ?? ''] }
              : activeOp === 'is_empty' || activeOp === 'not_empty'
                ? {}
                : { value: value[0] ?? '' }),
        }
      : null;

  const add = () => {
    if (!draft || !chipComplete(draft)) return;
    setLabels((l) => ({ ...l, ...names }));
    set({ filters: [...state.filters, draft] });
    setField('');
    setOp('');
    setValue([]);
  };

  return (
    <Section title="Filters">
      <ul className="flex flex-wrap gap-1" aria-label="Filters">
        {state.filters.map((chip) => (
          <li
            key={chip.id}
            className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs"
          >
            {chipLabel(chip, fields, labels)}
            <button
              type="button"
              aria-label={`Remove filter ${chipLabel(chip, fields, labels)}`}
              onClick={() => set({ filters: state.filters.filter((c) => c.id !== chip.id) })}
            >
              <X className="size-3" />
            </button>
          </li>
        ))}
      </ul>
      <div className="space-y-1 rounded border border-dashed border-border p-2">
        <Select
          aria-label="Filter field"
          value={field}
          onChange={(e) => {
            setField(e.target.value);
            setOp('');
            setValue([]);
          }}
        >
          <option value="">Add filter…</option>
          {filterable.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </Select>
        {def ? (
          <>
            <Select
              aria-label="Filter condition"
              value={activeOp}
              onChange={(e) => setOp(e.target.value as FilterOp)}
            >
              {ops.map((o) => (
                <option key={o} value={o}>
                  {OP_LABELS[o]}
                </option>
              ))}
            </Select>
            {activeOp === 'is_empty' || activeOp === 'not_empty' ? null : choices.length ||
              def.filterKind === 'ids' ? (
              <Select
                aria-label="Filter value"
                multiple={activeOp === 'in'}
                value={activeOp === 'in' ? value : (value[0] ?? '')}
                onChange={(e) => setValue(Array.from(e.target.selectedOptions).map((o) => o.value))}
                className={activeOp === 'in' ? 'h-24' : undefined}
              >
                {activeOp === 'in' ? null : <option value="">Choose…</option>}
                {choices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            ) : activeOp === 'between' ? (
              <div className="flex gap-2">
                {[0, 1].map((i) => (
                  <Input
                    key={i}
                    aria-label={i === 0 ? 'From value' : 'To value'}
                    type={def.filterKind === 'date' ? 'date' : 'text'}
                    value={value[i] ?? ''}
                    onChange={(e) => {
                      const next = [...value];
                      next[i] = e.target.value;
                      setValue(next);
                    }}
                  />
                ))}
              </div>
            ) : (
              <Input
                aria-label="Filter value"
                type={def.filterKind === 'date' ? 'date' : 'text'}
                inputMode={def.filterKind === 'number' ? 'decimal' : undefined}
                value={value[0] ?? ''}
                onChange={(e) => setValue([e.target.value])}
              />
            )}
            <Button readOnlyOk size="sm" onClick={add} disabled={!draft || !chipComplete(draft)}>
              Add filter
            </Button>
          </>
        ) : null}
      </div>
    </Section>
  );
}

function Grouping({ state, set, fields }: { state: BuilderState; set: SetState; fields: BuilderField[] }) {
  const groupable = fields.filter((f) => f.groupable);
  const summable = fields.filter((f) => f.aggregations.includes('sum'));
  const sort = state.sort[0];
  return (
    <>
      {state.pivot ? null : (
        <Section title="Group by">
          {[0, 1].map((level) => (
            <Select
              key={level}
              aria-label={level === 0 ? 'Group by' : 'Then group by'}
              value={state.groupBy[level] ?? ''}
              disabled={level === 1 && !state.groupBy[0]}
              onChange={(e) => set({ groupBy: setGroupLevel(state.groupBy, level, e.target.value || null) })}
            >
              <option value="">{level === 0 ? 'No grouping' : 'No second level'}</option>
              {groupable.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </Select>
          ))}
          {state.groupBy.length ? (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!state.detail}
                onChange={(e) => set({ detail: !e.target.checked })}
              />
              Show subtotals only
            </label>
          ) : null}
        </Section>
      )}
      <Section title="Sort">
        <div className="flex gap-2">
          <Select
            aria-label="Sort by"
            value={sort?.field ?? ''}
            onChange={(e) =>
              set({
                sort: e.target.value ? [{ field: e.target.value, direction: sort?.direction ?? 'asc' }] : [],
              })
            }
          >
            <option value="">Default order</option>
            {fields.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
          {sort ? (
            <Select
              aria-label="Sort direction"
              value={sort.direction}
              onChange={(e) =>
                set({ sort: [{ field: sort.field, direction: e.target.value as 'asc' | 'desc' }] })
              }
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </Select>
          ) : null}
        </div>
      </Section>
      <Section title="Pivot">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={Boolean(state.pivot)}
            onChange={(e) =>
              set({
                pivot: e.target.checked
                  ? {
                      rowField: groupable[0]?.key ?? '',
                      columnField: groupable[1]?.key ?? '',
                      measure: summable[0]?.key ?? null,
                      aggregate: summable.length ? 'sum' : 'count',
                    }
                  : null,
              })
            }
          />
          Show as a pivot table
        </label>
        {state.pivot ? (
          <div className="space-y-1">
            {(['rowField', 'columnField'] as const).map((k) => (
              <Select
                key={k}
                aria-label={k === 'rowField' ? 'Pivot rows' : 'Pivot columns'}
                value={state.pivot![k]}
                onChange={(e) => set({ pivot: { ...state.pivot!, [k]: e.target.value } })}
              >
                {groupable.map((f) => (
                  <option key={f.key} value={f.key}>
                    {k === 'rowField' ? 'Rows: ' : 'Columns: '}
                    {f.label}
                  </option>
                ))}
              </Select>
            ))}
            <Select
              aria-label="Pivot value"
              value={state.pivot.aggregate === 'count' ? '__count' : (state.pivot.measure ?? '')}
              onChange={(e) =>
                set({
                  pivot:
                    e.target.value === '__count'
                      ? { ...state.pivot!, aggregate: 'count', measure: null }
                      : { ...state.pivot!, aggregate: 'sum', measure: e.target.value },
                })
              }
            >
              {summable.map((f) => (
                <option key={f.key} value={f.key}>
                  Sum of {f.label}
                </option>
              ))}
              <option value="__count">Count of rows</option>
            </Select>
          </div>
        ) : null}
      </Section>
    </>
  );
}

function PreviewTable({ table }: { table: ReportTable }) {
  const navigate = useNavigate();
  const rows = flattenRows(table.rows);
  return (
    <div className="relative overflow-x-auto">
      {table.notice ? <p className="mb-2 text-sm text-muted">{table.notice}</p> : null}
      <table className="w-full text-sm" data-testid="rb-preview">
        <thead>
          <tr className="border-b border-border text-left text-xs uppercase text-muted">
            {table.columns.map((c) => (
              <th
                key={c.key}
                className={c.type === 'money' || c.type === 'number' ? 'px-2 py-1 text-right' : 'px-2 py-1'}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, depth }) => {
            const href = row.link ? builderRowHref(row.link) : null;
            const strong = row.kind !== 'data';
            return (
              <tr
                key={row.id}
                className={strong ? 'border-t border-border font-semibold' : 'border-t border-border/50'}
              >
                {table.columns.map((c, i) => {
                  const text = formatCell(row.cells[camel(c.key)] ?? row.cells[c.key] ?? null, c);
                  const numeric = c.type === 'money' || c.type === 'number';
                  return (
                    <td
                      key={c.key}
                      className={numeric ? 'px-2 py-1 text-right tabular-nums' : 'px-2 py-1'}
                      style={i === 0 && depth ? { paddingLeft: `${0.5 + depth}rem` } : undefined}
                    >
                      {i === 0 && href && text ? (
                        <a
                          href={href}
                          className="text-primary hover:underline"
                          onClick={(e) => {
                            e.preventDefault();
                            void navigate({ to: href as never });
                          }}
                        >
                          {text}
                        </a>
                      ) : numeric ? (
                        <Money>{text}</Money>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SaveDialog({
  open,
  onOpenChange,
  savedId,
  initial,
  defaultName,
  spec,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  savedId?: number;
  initial?: { name: string; groupId: number | null; shared: boolean };
  defaultName: string;
  spec: ReportSpec;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const groups = useQuery({ ...rbq.groups(), enabled: open });
  const [name, setName] = useState(initial?.name ?? defaultName);
  const [groupId, setGroupId] = useState<string>(initial?.groupId ? String(initial.groupId) : '');
  const [newGroup, setNewGroup] = useState('');
  const [shared, setShared] = useState(initial?.shared ?? true);
  useEffect(() => {
    if (open && !name) setName(defaultName);
  }, [open, defaultName, name]);

  const save = useMutation({
    mutationFn: async () => {
      let gid = groupId && groupId !== 'new' ? Number(groupId) : null;
      if (groupId === 'new' && newGroup.trim()) gid = (await rbs().createGroup(newGroup.trim())).id;
      return rbs().save({ name: name.trim(), groupId: gid, shared, spec }, savedId);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['reports'] });
      toast(`${r.name} saved.`);
      onOpenChange(false);
      if (!savedId) void navigate({ to: '/reports/builder', search: { id: r.id } });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Save report customizations">
        <form
          className="space-y-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save.mutate();
          }}
        >
          {save.isError ? <FormAlert>{errorMessage(save.error)}</FormAlert> : null}
          <div>
            <Label htmlFor="rb-save-name">Custom report name</Label>
            <Input id="rb-save-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="rb-save-group">Add this report to a group</Label>
            <Select id="rb-save-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">No group</option>
              {(groups.data ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              <option value="new">Add new group…</option>
            </Select>
            {groupId === 'new' ? (
              <Input
                aria-label="New group name"
                className="mt-1"
                placeholder="Group name"
                value={newGroup}
                maxLength={100}
                onChange={(e) => setNewGroup(e.target.value)}
              />
            ) : null}
          </div>
          <div>
            <Label htmlFor="rb-save-share">Share with</Label>
            <Select
              id="rb-save-share"
              value={shared ? 'all' : 'none'}
              onChange={(e) => setShared(e.target.value === 'all')}
            >
              <option value="none">None (only me)</option>
              <option value="all">All</option>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
