import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { BANK_ACCOUNTS, CATEGORY_OPTIONS, PAYEE_OPTIONS, type FeedTxn } from '@/mocks/fixtures/banking';

type Mode = 'categorize' | 'match' | 'transfer';

/**
 * Expanded bank-feed row (spec 5.1): radio choice Categorize / Find match / Record as transfer,
 * each with its own fields and a primary button.
 */
export function FeedRowEditor({
  txn,
  onDone,
  onExclude,
}: {
  txn: FeedTxn;
  onDone: (txn: FeedTxn, result: string) => void;
  onExclude: () => void;
}) {
  const s = txn.suggestion;
  const [mode, setMode] = useState<Mode>(
    s.kind === 'match' ? 'match' : s.kind === 'transfer' ? 'transfer' : 'categorize',
  );
  const [payee, setPayee] = useState(txn.payee ?? '');
  const [category, setCategory] = useState(
    s.kind === 'category' ? s.category : txn.amount < 0 ? 'Uncategorized Expense' : 'Uncategorized Income',
  );
  const [memo, setMemo] = useState('');
  const candidates = s.kind === 'match' ? s.candidates : [];
  const [picked, setPicked] = useState<string[]>(candidates[0] ? [candidates[0].id] : []);
  const otherAccounts = BANK_ACCOUNTS.filter((a) => a.id !== txn.accountId);
  const [transferAccount, setTransferAccount] = useState(
    s.kind === 'transfer' ? s.account : (otherAccounts[0]?.name ?? ''),
  );
  const name = `mode-${txn.id}`;

  return (
    <div className="rounded-md border border-border bg-surface p-4">
      <fieldset className="flex flex-wrap gap-5 text-sm">
        <legend className="sr-only">What do you want to do with this transaction?</legend>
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
              onChange={() => setMode(v)}
              className="size-4 accent-[var(--primary)]"
            />
            {label}
          </label>
        ))}
      </fieldset>

      {mode === 'categorize' ? (
        <div className="mt-4 grid gap-4 md:grid-cols-[1fr_1fr_1.4fr]">
          <div>
            <Label htmlFor={`payee-${txn.id}`}>{txn.amount < 0 ? 'Vendor' : 'Customer'}</Label>
            <Input
              id={`payee-${txn.id}`}
              list={`payees-${txn.id}`}
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              placeholder="Select payee (optional)"
            />
            <datalist id={`payees-${txn.id}`}>
              {PAYEE_OPTIONS.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
          <div>
            <Label htmlFor={`cat-${txn.id}`}>Category</Label>
            <Select id={`cat-${txn.id}`} value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORY_OPTIONS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor={`memo-${txn.id}`}>Memo</Label>
            <Input id={`memo-${txn.id}`} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm md:col-span-2">
            <button type="button" className="inline-flex items-center gap-1 text-primary hover:underline">
              <Paperclip className="size-4" /> Add attachment
            </button>
            <button type="button" className="text-primary hover:underline">
              Split
            </button>
            <button type="button" className="text-primary hover:underline">
              Create a rule from this
            </button>
            <button type="button" className="text-primary hover:underline" onClick={onExclude}>
              Exclude
            </button>
          </div>
          <div className="flex justify-end md:col-span-1">
            <Button
              variant="primary"
              onClick={() => onDone(txn, `${txn.amount < 0 ? 'Expense' : 'Deposit'} · ${category}`)}
            >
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
                {candidates.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox
                      id={`c-${txn.id}-${c.id}`}
                      checked={picked.includes(c.id)}
                      onCheckedChange={(v) =>
                        setPicked(v ? [...picked, c.id] : picked.filter((x) => x !== c.id))
                      }
                    />
                    <label htmlFor={`c-${txn.id}-${c.id}`} className="flex-1">
                      {c.label}
                      <span className="ml-2 text-xs text-subtle">{formatDate(c.date)}</span>
                    </label>
                    <span className="num">{formatMoney(c.amount, { symbol: true })}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-muted">No records match this amount and date.</p>
          )}
          <div className="mt-3 flex items-center justify-between">
            <button type="button" className="text-sm text-primary hover:underline">
              Find other records
            </button>
            <Button
              variant="primary"
              disabled={picked.length === 0}
              onClick={() =>
                onDone(
                  txn,
                  `Matched · ${candidates
                    .filter((c) => picked.includes(c.id))
                    .map((c) => c.label)
                    .join(', ')}`,
                )
              }
            >
              Match
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'transfer' ? (
        <div className="mt-4 grid gap-4 md:grid-cols-[1fr_1.4fr_auto] md:items-end">
          <div>
            <Label htmlFor={`tr-${txn.id}`}>{txn.amount < 0 ? 'Transferred to' : 'Transferred from'}</Label>
            <Select
              id={`tr-${txn.id}`}
              value={transferAccount}
              onChange={(e) => setTransferAccount(e.target.value)}
            >
              {otherAccounts.map((a) => (
                <option key={a.id}>{a.name}</option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor={`trm-${txn.id}`}>Memo</Label>
            <Input id={`trm-${txn.id}`} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </div>
          <Button variant="primary" onClick={() => onDone(txn, `Transfer · ${transferAccount}`)}>
            Transfer
          </Button>
        </div>
      ) : null}
    </div>
  );
}
