import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import type { TaxIdType, VendorTaxProfile, VendorTaxProfileInput } from '@/data/types';

/** What the vendor form holds for 1099 until Save. */
export interface VendorTaxDraft {
  track1099: boolean;
  taxIdType: TaxIdType | null;
  /** The new ID typed in; undefined keeps the stored one, null clears it. */
  taxId: string | null | undefined;
}

export const draftFromProfile = (p: VendorTaxProfile | null): VendorTaxDraft => ({
  track1099: p?.track1099 ?? false,
  taxIdType: p?.taxIdType ?? null,
  taxId: undefined,
});

/** 9 digits once dashes are removed (the engine checks again). */
export const validTaxId = (value: string) => /^\d{9}$/.test(value.replace(/-/g, '').trim());

/** The request body for the draft, or null when nothing changed. */
export function draftToInput(
  draft: VendorTaxDraft,
  profile: VendorTaxProfile | null,
): VendorTaxProfileInput | null {
  const typeChanged = draft.taxIdType !== (profile?.taxIdType ?? null);
  const flagChanged = draft.track1099 !== (profile?.track1099 ?? false);
  if (!flagChanged && !typeChanged && draft.taxId === undefined) return null;
  return {
    track1099: draft.track1099,
    ...(typeChanged || draft.taxId ? { taxIdType: draft.taxIdType } : {}),
    ...(draft.taxId !== undefined ? { taxId: draft.taxId ? draft.taxId.trim() : null } : {}),
  };
}

/**
 * Business ID no. and Track payments for 1099, in the vendor form's Additional info. A saved ID shows only its
 * last four digits; "Replace" opens an empty field for a new one. The full ID never comes back from the server.
 */
export function VendorTaxFields({
  profile,
  draft,
  onChange,
  error,
}: {
  profile: VendorTaxProfile | null;
  draft: VendorTaxDraft;
  onChange: (next: VendorTaxDraft) => void;
  error?: string | null;
}) {
  const saved = profile?.hasTaxId && draft.taxId === undefined;
  const [editing, setEditing] = useState(!profile?.hasTaxId);
  const noKey = profile !== null && !profile.encryptionAvailable;

  return (
    <>
      <div>
        <Label htmlFor="vend-business-id">Business ID no.</Label>
        {saved && !editing ? (
          <div className="flex items-center gap-2">
            <span className="num text-sm" data-testid="tax-id-masked">
              {profile?.taxIdMasked}
            </span>
            <Button size="sm" onClick={() => setEditing(true)}>
              Replace
            </Button>
            <Button size="sm" onClick={() => onChange({ ...draft, taxId: null })}>
              Remove
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Select
              aria-label="Tax ID type"
              className="w-24"
              value={draft.taxIdType ?? ''}
              onChange={(e) =>
                onChange({ ...draft, taxIdType: (e.target.value || null) as TaxIdType | null })
              }
            >
              <option value="">Type</option>
              <option value="ein">EIN</option>
              <option value="ssn">SSN</option>
            </Select>
            <Input
              id="vend-business-id"
              autoComplete="off"
              inputMode="numeric"
              placeholder={noKey ? 'Not available on this server' : '9 digits'}
              disabled={noKey}
              aria-invalid={Boolean(error)}
              value={draft.taxId ?? ''}
              onChange={(e) =>
                onChange({ ...draft, taxId: e.target.value === '' ? undefined : e.target.value })
              }
            />
          </div>
        )}
        {draft.taxId === null ? (
          <p className="mt-1 text-xs text-muted">The tax ID is removed when you save.</p>
        ) : null}
        {noKey ? (
          <p className="mt-1 text-xs text-muted">
            Tax IDs can’t be stored until the server administrator sets an encryption key.
          </p>
        ) : null}
        {error ? <p className="mt-1 text-xs text-danger">{error}</p> : null}
      </div>
      <div className="flex flex-col justify-end">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            aria-label="Track payments for 1099"
            checked={draft.track1099}
            onCheckedChange={(v) => onChange({ ...draft, track1099: v === true })}
          />
          Track payments for 1099
        </label>
      </div>
    </>
  );
}
