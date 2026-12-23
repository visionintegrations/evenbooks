import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Input, Label } from '@/components/ui/input';
import { reactivateCompany, suspendCompany, type SystemCompany } from '@/data/engine/system-admin';
import { ActionDialog } from './ActionDialog';
import {
  REASON_MAX,
  adminErrorMessage,
  companyLabel,
  confirmTextOf,
  hasCode,
  heldSentence,
} from './system-logic';

/** Suspend or reactivate one company. The API wants a reason and the company's name typed back. */
export function SuspendDialog({
  company,
  mode,
  onClose,
  onSuspendOff,
}: {
  company: SystemCompany;
  mode: 'suspend' | 'reactivate';
  onClose: () => void;
  /** The server answered that suspending is turned off. */
  onSuspendOff: () => void;
}) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const expected = confirmTextOf(company);
  const suspend = mode === 'suspend';
  const m = useMutation({
    mutationFn: () => (suspend ? suspendCompany : reactivateCompany)(company.id, reason.trim(), confirm),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['system', 'companies'] });
      void client.invalidateQueries({ queryKey: ['system', 'people'] });
      onClose();
    },
    onError: (e) => {
      if (hasCode(e, 'SUSPEND_DISABLED')) onSuspendOff();
      // The company was renamed since the list loaded: reload it, show the new name and ask again.
      if (hasCode(e, 'CONFIRMATION_MISMATCH')) {
        setConfirm('');
        void client.invalidateQueries({ queryKey: ['system', 'companies'] });
      }
    },
  });
  const held = heldSentence(company.heldEvents);
  return (
    <ActionDialog
      title={`${suspend ? 'Suspend' : 'Reactivate'} ${companyLabel(company)}?`}
      description={
        suspend
          ? 'People in this company, and its API keys, are locked out at once. Open dashboards are disconnected, public links stop working, and background jobs wait. No data is changed.'
          : 'Access comes back at once, and waiting jobs and held payment notices are applied.'
      }
      error={m.isError ? adminErrorMessage(m.error) : null}
      confirmLabel={suspend ? 'Suspend company' : 'Reactivate company'}
      danger={suspend}
      pending={m.isPending}
      canSubmit={reason.trim().length > 0 && confirm === expected}
      onSubmit={() => m.mutate()}
      onClose={onClose}
    >
      {!suspend && company.suspension ? (
        <p className="text-sm text-muted">Suspended for: {company.suspension.reason}</p>
      ) : null}
      {!suspend && held ? <p className="text-sm">{held}</p> : null}
      <div>
        <Label htmlFor="suspend-reason">Reason (kept in the record of changes)</Label>
        <Input
          id="suspend-reason"
          value={reason}
          maxLength={REASON_MAX}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="suspend-confirm">
          {company.name
            ? 'Type the company name to confirm'
            : 'This company has no name: type its id to confirm'}
          {': '}
          <strong>{expected}</strong>
        </Label>
        <Input
          id="suspend-confirm"
          value={confirm}
          autoComplete="off"
          onChange={(e) => setConfirm(e.target.value)}
        />
      </div>
    </ActionDialog>
  );
}
