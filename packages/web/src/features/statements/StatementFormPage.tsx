/**
 * Create statements (B3, spec 3.8): Statement type, Statement date, Customer balance status, Start/End date (range
 * types only), Apply; then a grid of recipients with their balance. Print or Preview opens one PDF per customer;
 * Save and close records the statements (nothing posts).
 */
import { useEffect, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { sds, type BalanceStatus, type StatementParams } from '@/data/sales-docs';
import { sq } from '@/data/sales-docs-queries';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { sendApi } from '@/data/send';
import { SendFormDialog } from '@/features/send/SendFormDialog';
import { invalidAddresses, parseAddresses, statementDraft } from '@/features/send/send-logic';
import {
  defaultSelection,
  defaultStatementForm,
  printError,
  STATEMENT_TYPES,
  statementFormError,
  toStatementParams,
  usesDateRange,
  type StatementFormValues,
} from './statement-form';

const BALANCE_STATUSES: { value: BalanceStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'all', label: 'All' },
];

/** Errors that fail every customer alike (no SMTP, mail server refused: 502), so the batch stops. */
const stopsBatch = (e: unknown) =>
  e instanceof ApiError && (e.codes.includes('MAIL_NOT_CONFIGURED') || e.status === 502);

export function StatementFormPage() {
  const search = useSearch({ strict: false }) as { customerId?: string };
  const navigate = useNavigate();
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<StatementFormValues>(() => defaultStatementForm(todayIso()));
  const [status, setStatus] = useState<BalanceStatus>(search.customerId ? 'all' : 'open');
  const [applied, setApplied] = useState<{ params: StatementParams; status: BalanceStatus } | null>(() => ({
    params: toStatementParams(defaultStatementForm(todayIso())),
    status: search.customerId ? 'all' : 'open',
  }));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const recipients = useQuery({
    ...sq.recipients(applied?.params ?? toStatementParams(form), applied?.status ?? status),
    enabled: applied !== null,
  });

  // A fresh recipient list resets the ticks (a customer row action ticks only that customer).
  useEffect(() => {
    if (!recipients.data) return;
    setSelected(
      search.customerId && recipients.data.some((r) => r.customerId === search.customerId)
        ? new Set([search.customerId])
        : defaultSelection(recipients.data),
    );
  }, [recipients.data, search.customerId]);

  const apply = () => {
    const err = statementFormError(form);
    setError(err);
    if (!err) setApplied({ params: toStatementParams(form), status });
  };

  const rows = recipients.data ?? [];
  const selectedIds = rows.filter((r) => selected.has(r.customerId)).map((r) => r.customerId);
  const allTicked = rows.length > 0 && selectedIds.length === rows.length;

  const printPreview = async () => {
    const err = printError(selectedIds.length);
    if (err || !applied) return setError(err);
    setBusy(true);
    setError(null);
    try {
      for (const id of selectedIds) {
        const blob = await sds().statementPdf(id, applied.params);
        window.open(URL.createObjectURL(blob), '_blank', 'noopener');
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveAndClose = async () => {
    if (!applied || selectedIds.length === 0) return setError('Select at least one customer.');
    setBusy(true);
    setError(null);
    try {
      const saved = await sds().saveStatements(applied.params, selectedIds);
      await queryClient.invalidateQueries({ queryKey: ['statements'] });
      toast(`${saved.length} ${saved.length === 1 ? 'statement' : 'statements'} saved.`);
      if (router.history.canGoBack()) router.history.back();
      else void navigate({ to: '/customers' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const selectedRows = rows.filter((r) => selected.has(r.customerId));
  const withEmail = selectedRows.filter((r) => r.email);
  const noEmail = selectedRows.filter((r) => !r.email);

  /** Save and send: checks the selection, then the email dialog saves the statements and mails each customer. */
  const openSend = () => {
    if (!applied || selectedIds.length === 0) return setError('Select at least one customer.');
    if (withEmail.length === 0) return setError('None of the selected customers has an email address.');
    setError(null);
    setSending(true);
  };

  const sendAll = async (draft: { subject: string; message: string; attachPdf: boolean; cc: string[] }) => {
    if (!applied) return;
    await sds().saveStatements(applied.params, selectedIds);
    const failed: string[] = [];
    const failedIds: string[] = [];
    for (const [i, r] of withEmail.entries()) {
      const to = parseAddresses(r.email);
      const bad = to.length === 0 ? [r.email] : invalidAddresses(to);
      if (bad.length) {
        failed.push(`${r.name} (invalid email address ${bad.join(', ')})`);
        failedIds.push(r.customerId);
        continue;
      }
      try {
        await sendApi.sendStatement(r.customerId, applied.params, { ...draft, to });
      } catch (e) {
        if (stopsBatch(e)) {
          // No SMTP, or the mail server refusing: every remaining customer would fail the same way.
          if (failedIds.length === i) throw e;
          for (const rest of withEmail.slice(i)) {
            failed.push(`${rest.name} (${errorMessage(e)})`);
            failedIds.push(rest.customerId);
          }
          break;
        }
        failed.push(`${r.name} (${errorMessage(e)})`);
        failedIds.push(r.customerId);
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['statements'] });
    // After a partial failure only the unsent customers stay ticked, so a retry does not mail (and log) twice.
    if (failedIds.length) setSelected(new Set(failedIds));
    setSending(false);
    const sentCount = withEmail.length - failed.length;
    toast(`${sentCount} ${sentCount === 1 ? 'statement' : 'statements'} sent.`);
    if (failed.length || noEmail.length) {
      setError(
        [
          failed.length ? `Not sent: ${failed.join('; ')}.` : '',
          noEmail.length
            ? `No email address: ${noEmail.map((r) => r.name).join(', ')} (saved, not sent).`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    }
  };

  const close = () => {
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/customers' });
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-5">
        <FileText className="size-5 text-primary" />
        <h1 className="text-lg font-semibold">Create statements</h1>
        <button
          type="button"
          className="ml-auto rounded-full p-2 text-muted hover:bg-surface-hover"
          aria-label="Close"
          onClick={close}
        >
          <X className="size-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1100px] px-6 py-5">
          <div className="flex flex-wrap items-end gap-4">
            <div className="w-56">
              <Label htmlFor="st-type">Statement type</Label>
              <Select
                id="st-type"
                value={form.statementType}
                onChange={(e) =>
                  setForm({ ...form, statementType: e.target.value as StatementFormValues['statementType'] })
                }
              >
                {STATEMENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-44">
              <Label htmlFor="st-date">Statement date</Label>
              <Input
                id="st-date"
                type="date"
                value={form.statementDate}
                onChange={(e) => setForm({ ...form, statementDate: e.target.value })}
              />
            </div>
            <div className="w-44">
              <Label htmlFor="st-status">Customer balance status</Label>
              <Select
                id="st-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as BalanceStatus)}
              >
                {BALANCE_STATUSES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </div>
            {usesDateRange(form.statementType) ? (
              <>
                <div className="w-44">
                  <Label htmlFor="st-start">Start date</Label>
                  <Input
                    id="st-start"
                    type="date"
                    value={form.startDate}
                    onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                  />
                </div>
                <div className="w-44">
                  <Label htmlFor="st-end">End date</Label>
                  <Input
                    id="st-end"
                    type="date"
                    value={form.endDate}
                    onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                  />
                </div>
              </>
            ) : null}
            <Button readOnlyOk onClick={apply}>
              Apply
            </Button>
          </div>

          <div className="mt-5">
            {recipients.isError ? (
              <LoadError error={recipients.error} onRetry={() => void recipients.refetch()} />
            ) : recipients.isPending ? (
              <Loading label="Finding customers…" />
            ) : (
              <table className="w-full text-sm" aria-label="Recipients">
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                    <th className="w-10 py-1.5">
                      <Checkbox
                        aria-label="Select all customers"
                        checked={allTicked}
                        onCheckedChange={(v) =>
                          setSelected(v === true ? new Set(rows.map((r) => r.customerId)) : new Set())
                        }
                      />
                    </th>
                    <th className="py-1.5">Recipients</th>
                    <th className="py-1.5">Email address</th>
                    <th className="py-1.5 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-muted">
                        No customers match these settings.
                      </td>
                    </tr>
                  ) : null}
                  {rows.map((r) => (
                    <tr key={r.customerId} className="border-b border-border">
                      <td className="py-1.5">
                        <Checkbox
                          aria-label={`Select ${r.name}`}
                          checked={selected.has(r.customerId)}
                          onCheckedChange={(v) => {
                            const next = new Set(selected);
                            if (v === true) next.add(r.customerId);
                            else next.delete(r.customerId);
                            setSelected(next);
                          }}
                        />
                      </td>
                      <td className="py-1.5">{r.name}</td>
                      <td className="py-1.5 text-muted">{r.email || '—'}</td>
                      <td className="num py-1.5 text-right">{formatMoney(r.balance, { symbol: true })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-sm text-muted">
              {selectedIds.length} of {rows.length} selected
            </p>
          </div>
          <div className="mt-3 max-w-lg">
            <FormAlert>{error}</FormAlert>
          </div>
        </div>
      </div>
      <div className="form-footer flex h-14 shrink-0 items-center gap-2 bg-footer-bar px-5 text-footer-bar-fg">
        <Button variant="footer" onClick={close}>
          Cancel
        </Button>
        <div className="mx-auto">
          <Button
            variant="ghost"
            className="text-footer-bar-fg hover:bg-white/10"
            disabled={busy}
            onClick={() => void printPreview()}
          >
            Print or Preview
          </Button>
        </div>
        <Button variant="footer" disabled={busy} onClick={() => void saveAndClose()}>
          Save and close
        </Button>
        <Button variant="footer-primary" disabled={busy} onClick={openSend}>
          Save and send
        </Button>
      </div>
      {sending && applied ? (
        <SendFormDialog
          title={`Send ${withEmail.length === 1 ? 'statement' : `${withEmail.length} statements`}`}
          recipientsNote={
            `Each customer gets their own statement at the email address on file: ${withEmail
              .map((r) => `${r.name} <${r.email}>`)
              .join(', ')}.` +
            (noEmail.length
              ? ` Saved but not emailed (no address): ${noEmail.map((r) => r.name).join(', ')}.`
              : '')
          }
          loadDraft={async () => statementDraft('', null, applied.params.statementDate)}
          onSend={sendAll}
          onClose={() => setSending(false)}
        />
      ) : null}
    </div>
  );
}
