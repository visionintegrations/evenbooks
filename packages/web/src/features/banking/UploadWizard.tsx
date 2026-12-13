import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Label, Select } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { invalidateBanking } from '@/data/banking/queries';
import { bankingDs } from '@/data/banking/source';
import type { CsvDateFormat, CsvMapping, FeedAccount, ImportPreview } from '@/data/banking/types';
import { errorMessage } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

const MAX_BYTES = 5 * 1024 * 1024;
const DATE_FORMATS: CsvDateFormat[] = ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YY', 'DD/MM/YY'];

type Step = 'file' | 'map' | 'review';

/**
 * Upload from file (spec 5.1): pick the account and a bank file (.qbo, .qfx, .ofx or .csv), map CSV columns,
 * review the rows (duplicates are skipped) and import them into For review.
 */
export function UploadWizard({
  open,
  onOpenChange,
  accounts,
  defaultAccountId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: FeedAccount[];
  defaultAccountId: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState<Step>('file');
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setStep('file');
    setFile(null);
    setMapping(null);
    setPreview(null);
    setError(null);
  };

  const runPreview = useMutation({
    mutationFn: (csv: CsvMapping | null) =>
      bankingDs().preview({
        accountId,
        content: file?.content ?? '',
        fileName: file?.name ?? '',
        ...(csv ? { csv } : {}),
      }),
    onSuccess: (p, csv) => {
      setError(null);
      setPreview(p);
      if (p.needsMapping && !csv) {
        const cols = p.columns;
        const find = (re: RegExp) => cols.find((c) => re.test(c)) ?? '';
        setMapping({
          dateColumn: find(/date/i) || (cols[0] ?? ''),
          descriptionColumn: find(/desc|memo|name|detail/i) || (cols[1] ?? ''),
          amountMode: find(/debit/i) && find(/credit/i) ? 'debit_credit' : 'single',
          amountColumn: find(/amount/i) || (cols[2] ?? ''),
          debitColumn: find(/debit/i),
          creditColumn: find(/credit/i),
          negate: false,
          dateFormat: 'MM/DD/YYYY',
        });
        setStep('map');
      } else setStep('review');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const runImport = useMutation({
    mutationFn: () =>
      bankingDs().importFile({
        accountId,
        content: file?.content ?? '',
        fileName: file?.name ?? '',
        ...(mapping ? { csv: mapping } : {}),
      }),
    onSuccess: (r) => {
      invalidateBanking(qc);
      const extra = [
        r.duplicates ? `${r.duplicates} duplicate${r.duplicates === 1 ? '' : 's'} skipped` : '',
        r.autoAdded ? `${r.autoAdded} added by rules` : '',
        r.autoExcluded ? `${r.autoExcluded} excluded by rules` : '',
      ].filter(Boolean);
      toast(
        `Imported ${r.imported} transaction${r.imported === 1 ? '' : 's'}${extra.length ? ` (${extra.join(', ')})` : ''}.`,
      );
      reset();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const onFile = async (f: File | undefined) => {
    setError(null);
    if (!f) return setFile(null);
    if (f.size > MAX_BYTES) return setError('The file is larger than 5 MB.');
    if (!/\.(qbo|qfx|ofx|csv)$/i.test(f.name)) return setError('Choose a .qbo, .qfx, .ofx or .csv file.');
    setFile({ name: f.name, content: await readText(f) });
  };

  const m = mapping;
  const setM = (patch: Partial<CsvMapping>) => m && setMapping({ ...m, ...patch });
  const columnSelect = (
    id: string,
    label: string,
    value: string | undefined,
    onChange: (v: string) => void,
  ) => (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select column</option>
        {preview?.columns.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
    </div>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent title="Upload transactions from a file" className="max-w-3xl">
        {step === 'file' ? (
          <div className="grid gap-4">
            <div>
              <Label htmlFor="upload-account">Bank account</Label>
              <Select id="upload-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="upload-file">Bank file (.qbo, .qfx, .ofx or .csv, up to 5 MB)</Label>
              <input
                id="upload-file"
                type="file"
                accept=".qbo,.qfx,.ofx,.csv"
                className="block w-full text-sm"
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
              <p className="mt-1 text-xs text-muted">
                Download the file from your bank’s website. Transactions you already have are skipped.
              </p>
            </div>
            <div className="flex justify-end">
              <Button
                variant="primary"
                disabled={!file || !accountId || runPreview.isPending}
                onClick={() => runPreview.mutate(null)}
              >
                Continue
              </Button>
            </div>
          </div>
        ) : null}

        {step === 'map' && m ? (
          <div className="grid gap-4">
            <p className="text-sm text-muted">Tell us which columns hold the date, description and amount.</p>
            <div className="grid gap-4 md:grid-cols-2">
              {columnSelect('map-date', 'Date', m.dateColumn, (v) => setM({ dateColumn: v }))}
              <div>
                <Label htmlFor="map-date-format">Date format</Label>
                <Select
                  id="map-date-format"
                  value={m.dateFormat}
                  onChange={(e) => setM({ dateFormat: e.target.value as CsvDateFormat })}
                >
                  {DATE_FORMATS.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </Select>
              </div>
              {columnSelect('map-desc', 'Description', m.descriptionColumn, (v) =>
                setM({ descriptionColumn: v }),
              )}
              <div>
                <Label htmlFor="map-amount-mode">Amount columns</Label>
                <Select
                  id="map-amount-mode"
                  value={m.amountMode}
                  onChange={(e) => setM({ amountMode: e.target.value as CsvMapping['amountMode'] })}
                >
                  <option value="single">One column (negative = money out)</option>
                  <option value="debit_credit">Two columns (money out, money in)</option>
                </Select>
              </div>
              {m.amountMode === 'single' ? (
                <>
                  {columnSelect('map-amount', 'Amount', m.amountColumn, (v) => setM({ amountColumn: v }))}
                  <label className="flex items-center gap-2 self-end text-sm">
                    <input
                      type="checkbox"
                      checked={!!m.negate}
                      onChange={(e) => setM({ negate: e.target.checked })}
                    />
                    Money out shows as a positive number
                  </label>
                </>
              ) : (
                <>
                  {columnSelect('map-debit', 'Money out (debit)', m.debitColumn, (v) =>
                    setM({ debitColumn: v }),
                  )}
                  {columnSelect('map-credit', 'Money in (credit)', m.creditColumn, (v) =>
                    setM({ creditColumn: v }),
                  )}
                </>
              )}
            </div>
            <div className="flex justify-between">
              <Button onClick={reset}>Back</Button>
              <Button variant="primary" disabled={runPreview.isPending} onClick={() => runPreview.mutate(m)}>
                Continue
              </Button>
            </div>
          </div>
        ) : null}

        {step === 'review' && preview ? (
          <div className="grid gap-3">
            <p className="text-sm">
              {preview.total} transaction{preview.total === 1 ? '' : 's'} found
              {preview.duplicates ? ` · ${preview.duplicates} already in Evenbooks (skipped)` : ''}
              {preview.statementBalance !== null
                ? ` · statement balance ${formatMoney(preview.statementBalance, { symbol: true })}`
                : ''}
            </p>
            <div className="max-h-72 overflow-auto rounded-md border border-border">
              <table className="w-full text-sm" aria-label="Transactions to import">
                <thead className="sticky top-0 bg-surface text-left text-xs text-muted">
                  <tr>
                    <th className="px-2 py-1 font-medium">Date</th>
                    <th className="px-2 py-1 font-medium">Description</th>
                    <th className="px-2 py-1 text-right font-medium">Amount</th>
                    <th className="px-2 py-1 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r, i) => (
                    <tr key={i} className={r.duplicate ? 'text-subtle' : undefined}>
                      <td className="num px-2 py-1">{formatDate(r.date)}</td>
                      <td className="px-2 py-1">{r.description}</td>
                      <td className="num px-2 py-1 text-right">{formatMoney(r.amount, { symbol: true })}</td>
                      <td className="px-2 py-1">{r.duplicate ? 'Duplicate' : 'New'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between">
              <Button onClick={reset}>Back</Button>
              <Button
                variant="primary"
                disabled={runImport.isPending || preview.total - preview.duplicates <= 0}
                onClick={() => runImport.mutate()}
              >
                Import {preview.total - preview.duplicates}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Reads a file as text with FileReader (works in every browser and in jsdom). */
function readText(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(new Error('The file could not be read.'));
    r.readAsText(f);
  });
}
