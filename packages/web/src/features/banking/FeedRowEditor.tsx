import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { bq } from '@/data/banking/queries';
import type { AddInput, FeedLine } from '@/data/banking/types';
import { q } from '@/data/queries';
import { formatDate } from '@/lib/dates';
import { formatMoney, parseMoney } from '@/lib/money';
import { useWriteLock } from '@/lib/write-lock';

type Mode = 'categorize' | 'match' | 'transfer';

export type FeedAction =
  | { kind: 'add'; input: AddInput; label: string }
  | { kind: 'match'; matches: { referenceType: string; referenceId: string }[]; label: string }
  | { kind: 'transfer'; accountId: string; memo: string; label: string };

interface SplitRow {
  accountId: string;
  amount: string;
  description: string;
  classId: string;
}

const CATEGORY_TYPES = new Set([
  'expense',
  'other-expense',
  'cost-of-goods-sold',
  'income',
  'other-income',
  'other-current-asset',
  'fixed-asset',
  'other-current-liability',
  'long-term-liability',
  'equity',
]);

/**
 * Expanded bank-feed row (spec 5.1): Categorize (one category or split) / Find match / Record as transfer,
 * each with its own fields and a primary button. The page performs the action through `bankingDs()`.
 */
export function FeedRowEditor({
  txn,
  accountId,
  busy,
  onDone,
  onExclude,
}: {
  txn: FeedLine;
  accountId: string;
  busy?: boolean;
  onDone: (action: FeedAction) => void;
  onExclude: () => void;
}) {
  const locked = useWriteLock();
  const s = txn.suggestion;
  const abs = Math.abs(txn.amount);
  const { data: accounts = [] } = useQuery(q.accounts());
  const { data: vendors = [] } = useQuery(q.vendors());
  const { data: dims } = useQuery(q.dimensions());
  const { data: bankAccounts = [] } = useQuery(bq.accounts());
  const { data: candidates = [] } = useQuery(bq.matches(txn.id));

  const [mode, setMode] = useState<Mode>(s?.action === 'transfer' ? 'transfer' : 'categorize');
  const [payeeId, setPayeeId] = useState('');
  const categories = accounts.filter((a) => a.active && CATEGORY_TYPES.has(a.accountType));
  const suggested = s && s.action === 'add' ? categories.find((a) => a.name === s.accountName) : undefined;
  const [categoryId, setCategoryId] = useState(suggested?.id ?? '');
  const [memo, setMemo] = useState('');
  const [classId, setClassId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [split, setSplit] = useState<SplitRow[] | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const others = bankAccounts.filter((a) => a.id !== accountId);
  const suggestedTransfer =
    s?.action === 'transfer' ? others.find((a) => a.name === s.accountName)?.id : undefined;
  const [transferId, setTransferId] = useState(suggestedTransfer ?? '');
  const [error, setError] = useState<string | null>(null);
  const name = `mode-${txn.id}`;
  const classesOn = !!dims?.classes.enabled;
  const locationsOn = !!dims?.locations.enabled;

  // Pre-tick a perfect match, or the only candidate there is.
  const chosen = picked ?? (candidates[0]?.perfect || candidates.length === 1 ? [key(candidates[0]!)] : []);
  const pickedTotal = candidates.filter((c) => chosen.includes(key(c))).reduce((t, c) => t + c.amount, 0);
  const splitTotal = (split ?? []).reduce((t, r) => t + (parseMoney(r.amount) ?? 0), 0);

  const submitAdd = () => {
    setError(null);
    const tags = { classId: classId || null, locationId: locationId || null };
    if (split) {
      if (split.some((r) => !r.accountId)) return setError('Choose a category on every split line.');
      if (splitTotal !== abs)
        return setError(`Split lines must add up to ${formatMoney(abs, { symbol: true })}.`);
      onDone({
        kind: 'add',
        label: `Split · ${split.length} lines`,
        input: {
          payeeId: payeeId || null,
          memo,
          ...tags,
          lines: split.map((r) => ({
            accountId: r.accountId,
            amount: parseMoney(r.amount) ?? 0,
            description: r.description,
            classId: r.classId || tags.classId,
            locationId: tags.locationId,
          })),
        },
      });
      return;
    }
    if (!categoryId) return setError('Choose a category.');
    const cat = categories.find((a) => a.id === categoryId);
    onDone({
      kind: 'add',
      label: `${txn.amount < 0 ? 'Expense' : 'Deposit'} · ${cat?.name ?? ''}`,
      input: { payeeId: payeeId || null, memo, accountId: categoryId, ...tags },
    });
  };

  return (
    <div
      role="group"
      aria-label={`Edit ${txn.description}`}
      className="rounded-md border border-border bg-surface p-4"
    >
      <fieldset className="flex flex-wrap gap-5 text-sm">
        <legend className="sr-only">How to record this bank line</legend>
        {(
          [
            ['categorize', 'Categorize'],
            ['match', 'Find match'],
            ['transfer', 'Record as transfer'],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="flex items-center gap-1.5 font-medium">
            <input
              type="radio"
              name={name}
              value={v}
              checked={mode === v}
              onChange={() => {
                setMode(v);
                setError(null);
              }}
              className="size-4 accent-[var(--primary)]"
            />
            {label}
          </label>
        ))}
      </fieldset>

      {mode === 'categorize' ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <Label htmlFor={`payee-${txn.id}`}>{txn.amount < 0 ? 'Vendor' : 'Payee'}</Label>
            <Select id={`payee-${txn.id}`} value={payeeId} onChange={(e) => setPayeeId(e.target.value)}>
              <option value="">{txn.payee ? `${txn.payee} (from bank)` : 'Select payee (optional)'}</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.displayName}
                </option>
              ))}
            </Select>
          </div>
          {split ? null : (
            <div>
              <Label htmlFor={`cat-${txn.id}`}>Category</Label>
              <Select id={`cat-${txn.id}`} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Select category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor={`memo-${txn.id}`}>Memo</Label>
            <Input id={`memo-${txn.id}`} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>
          {classesOn && !split ? (
            <div>
              <Label htmlFor={`class-${txn.id}`}>Class</Label>
              <Select id={`class-${txn.id}`} value={classId} onChange={(e) => setClassId(e.target.value)}>
                <option value="">None</option>
                {dims?.classes.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {locationsOn ? (
            <div>
              <Label htmlFor={`loc-${txn.id}`}>{dims?.locations.label || 'Location'}</Label>
              <Select id={`loc-${txn.id}`} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                <option value="">None</option>
                {dims?.locations.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          {split ? (
            <SplitEditor
              txnId={txn.id}
              rows={split}
              onChange={setSplit}
              categories={categories}
              classes={classesOn ? (dims?.classes.options ?? []) : null}
              total={abs}
              splitTotal={splitTotal}
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-4 text-sm md:col-span-2">
            <button
              hidden={locked}
              type="button"
              className="text-primary hover:underline"
              onClick={() =>
                setSplit(
                  split
                    ? null
                    : [
                        { accountId: categoryId, amount: formatMoney(abs), description: '', classId: '' },
                        { accountId: '', amount: '', description: '', classId: '' },
                      ],
                )
              }
            >
              {split ? 'Cancel split' : 'Split'}
            </button>
            <button
              hidden={locked}
              type="button"
              className="text-primary hover:underline"
              onClick={onExclude}
            >
              Exclude
            </button>
          </div>
          <div className="flex justify-end">
            <Button variant="primary" disabled={busy} onClick={submitAdd}>
              Add
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'match' ? (
        <div className="mt-4">
          {candidates.length ? (
            <>
              <p className="mb-2 text-sm text-muted">Records found (best match first)</p>
              <ul className="divide-y divide-border rounded-md border border-border">
                {candidates.map((c) => {
                  const k = key(c);
                  return (
                    <li key={k} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <Checkbox
                        id={`c-${txn.id}-${k}`}
                        checked={chosen.includes(k)}
                        onCheckedChange={(v) => setPicked(v ? [...chosen, k] : chosen.filter((x) => x !== k))}
                      />
                      <label htmlFor={`c-${txn.id}-${k}`} className="flex-1">
                        {c.label}
                        <span className="ml-2 text-xs text-subtle">{formatDate(c.date)}</span>
                      </label>
                      <span className="num">{formatMoney(c.amount, { symbol: true })}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 text-sm text-muted">
                Selected {formatMoney(pickedTotal, { symbol: true })} of {formatMoney(abs, { symbol: true })}
                {pickedTotal !== abs && chosen.length ? ' · the totals must be equal' : ''}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted">No records match this amount and date.</p>
          )}
          <div className="mt-3 flex justify-end">
            <Button
              variant="primary"
              disabled={busy || chosen.length === 0 || pickedTotal !== abs}
              onClick={() => {
                const sel = candidates.filter((c) => chosen.includes(key(c)));
                onDone({
                  kind: 'match',
                  label: `Matched · ${sel.map((c) => c.label).join(', ')}`,
                  matches: sel.map((c) => ({ referenceType: c.referenceType, referenceId: c.referenceId })),
                });
              }}
            >
              Match
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'transfer' ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-[1fr_1.4fr_auto] md:items-end">
          <div>
            <Label htmlFor={`tr-${txn.id}`}>{txn.amount < 0 ? 'Transferred to' : 'Transferred from'}</Label>
            <Select id={`tr-${txn.id}`} value={transferId} onChange={(e) => setTransferId(e.target.value)}>
              <option value="">Select account</option>
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor={`trm-${txn.id}`}>Memo</Label>
            <Input id={`trm-${txn.id}`} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>
          <Button
            variant="primary"
            disabled={busy || !transferId}
            onClick={() =>
              onDone({
                kind: 'transfer',
                accountId: transferId,
                memo,
                label: `Transfer · ${others.find((a) => a.id === transferId)?.name ?? ''}`,
              })
            }
          >
            Transfer
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const key = (c: { referenceType: string; referenceId: string }) => `${c.referenceType}:${c.referenceId}`;

function SplitEditor({
  txnId,
  rows,
  onChange,
  categories,
  classes,
  total,
  splitTotal,
}: {
  txnId: string;
  rows: SplitRow[];
  onChange: (rows: SplitRow[]) => void;
  categories: { id: string; name: string }[];
  classes: { id: string; name: string }[] | null;
  total: number;
  splitTotal: number;
}) {
  const set = (i: number, patch: Partial<SplitRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="md:col-span-3">
      <table className="w-full text-sm" aria-label="Split lines">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="py-1 font-medium">Category</th>
            <th className="py-1 font-medium">Description</th>
            {classes ? <th className="py-1 font-medium">Class</th> : null}
            <th className="py-1 text-right font-medium">Amount</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="pr-2 py-1">
                <Select
                  aria-label={`Split line ${i + 1} category`}
                  value={r.accountId}
                  onChange={(e) => set(i, { accountId: e.target.value })}
                >
                  <option value="">Select category</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </td>
              <td className="pr-2 py-1">
                <Input
                  aria-label={`Split line ${i + 1} description`}
                  value={r.description}
                  onChange={(e) => set(i, { description: e.target.value })}
                />
              </td>
              {classes ? (
                <td className="pr-2 py-1">
                  <Select
                    aria-label={`Split line ${i + 1} class`}
                    value={r.classId}
                    onChange={(e) => set(i, { classId: e.target.value })}
                  >
                    <option value="">None</option>
                    {classes.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </td>
              ) : null}
              <td className="py-1">
                <Input
                  aria-label={`Split line ${i + 1} amount`}
                  className="text-right"
                  inputMode="decimal"
                  value={r.amount}
                  onChange={(e) => set(i, { amount: e.target.value })}
                />
              </td>
              <td className="pl-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove split line ${i + 1}`}
                  disabled={rows.length <= 2}
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1 flex items-center justify-between text-sm">
        <button
          type="button"
          id={`split-add-${txnId}`}
          className="inline-flex items-center gap-1 text-primary hover:underline"
          onClick={() => onChange([...rows, { accountId: '', amount: '', description: '', classId: '' }])}
        >
          <Plus className="size-4" /> Add line
        </button>
        <span className={splitTotal === total ? 'text-muted' : 'text-danger'}>
          Total {formatMoney(splitTotal, { symbol: true })} of {formatMoney(total, { symbol: true })}
        </span>
      </div>
    </div>
  );
}
