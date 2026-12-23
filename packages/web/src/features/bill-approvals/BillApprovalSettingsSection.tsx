import { useState } from 'react';
import { useSettingsAccess } from '@/lib/permissions';
import { useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label } from '@/components/ui/input';
import { SectionEditor, SettingRow, SettingsSection } from '@/features/settings/SettingsSection';
import { formatMoney } from '@/lib/money';
import { saveApprovalSettings } from './api';
import { APPROVAL_KEYS, useApprovalSettings } from './hooks';
import { thresholdCents, thresholdError, type ApprovalSettings } from './model';

/** Settings → Expenses → Bill approval. Hidden on sample data and when the engine has no approvals module. */
export function BillApprovalSettingsSection() {
  const settings = useApprovalSettings();
  const { accounting } = useSettingsAccess();
  if (!settings.data) return null;
  const s = settings.data;
  return (
    <SettingsSection
      id="expenses-bill-approval"
      title="Bill approval"
      read={
        <>
          <SettingRow label="Require approval for bills">{s.enabled ? 'On' : 'Off'}</SettingRow>
          {s.enabled ? (
            <>
              <SettingRow label="Bills of this amount or more">
                {formatMoney(thresholdCents(s), { symbol: true })}
              </SettingRow>
              <SettingRow label="Who approves">Users whose role has the Approve bills permission</SettingRow>
              <SettingRow label="Self-approval">
                {s.allowSelfApproval ? 'Allowed' : 'Someone other than the person who entered the bill'}
              </SettingRow>
            </>
          ) : null}
        </>
      }
      editor={accounting ? (close) => <Editor s={s} close={close} /> : undefined}
    />
  );
}

function Editor({ s, close }: { s: ApprovalSettings; close: () => void }) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(s.enabled);
  const [threshold, setThreshold] = useState(s.threshold);
  const [allowSelf, setAllowSelf] = useState(s.allowSelfApproval);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <SectionEditor
      label="Bill approval"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const err = enabled ? thresholdError(threshold) : null;
        if (err) return { threshold: err };
        await saveApprovalSettings({
          enabled,
          threshold: threshold.trim() || '0',
          allowSelfApproval: allowSelf,
        });
        await queryClient.invalidateQueries({ queryKey: APPROVAL_KEYS.all });
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={enabled}
          onCheckedChange={(v) => setEnabled(v === true)}
          aria-label="Require approval for bills"
        />
        Require approval for bills
      </label>
      <div className="max-w-xs">
        <Label htmlFor="bill-approval-threshold">Bills of this amount or more need approval</Label>
        <Input
          id="bill-approval-threshold"
          inputMode="decimal"
          value={threshold}
          disabled={!enabled}
          aria-invalid={Boolean(errors.threshold)}
          onChange={(e) => setThreshold(e.target.value)}
        />
        {errors.threshold ? <p className="mt-1 text-xs text-danger">{errors.threshold}</p> : null}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={allowSelf}
          disabled={!enabled}
          onCheckedChange={(v) => setAllowSelf(v === true)}
          aria-label="Let the person who entered a bill approve it"
        />
        Let the person who entered a bill approve it
      </label>
    </SectionEditor>
  );
}
