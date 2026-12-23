/**
 * Settings → Sales → Products and services (G39): the default income, cost and inventory asset accounts a new item
 * starts with. They live in the engine `items` group (`preferred_sell_account`, `preferred_cost_account`,
 * `preferred_inventory_account`); the item form reads them through `emptyProduct` (see
 * docs/evenbooks/design/m8-g39-item-default-accounts.md).
 */
import { useSettingsAccess } from '@/lib/permissions';
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Label, Select } from '@/components/ui/input';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { Account, Preferences } from '@/data/types';
import { EXPENSE_TYPES, INCOME_TYPES, INVENTORY_TYPES } from '@/features/products/product-schema';
import { changedPreferences } from './settings-model';
import { SectionEditor, SettingRow, SettingsSection, UnavailableRow } from './SettingsSection';

type ItemDefaultKey = 'itemIncomeAccountId' | 'itemCostAccountId' | 'itemInventoryAccountId';

const FIELDS: { key: ItemDefaultKey; id: string; label: string; types: string[] }[] = [
  {
    key: 'itemIncomeAccountId',
    id: 'set-item-income',
    label: 'Default income account for products',
    types: INCOME_TYPES,
  },
  {
    key: 'itemCostAccountId',
    id: 'set-item-cost',
    label: 'Default cost account for inventory items',
    types: EXPENSE_TYPES,
  },
  {
    key: 'itemInventoryAccountId',
    id: 'set-item-inventory',
    label: 'Default inventory asset account',
    types: INVENTORY_TYPES,
  },
];

/** Active accounts of the field's types, plus the saved one even if it was made inactive. */
export const itemDefaultChoices = (accounts: Account[], types: string[], keep: string | null) =>
  accounts
    .filter((a) => (a.active || a.id === keep) && types.includes(a.accountType))
    .sort((a, b) => a.name.localeCompare(b.name));

export function ProductsSettingsSection({ p }: { p: Preferences }) {
  const accounts = useQuery(q.accounts());
  const { accounting } = useSettingsAccess();
  const name = (id: string | null) =>
    id ? (accounts.data?.find((a) => a.id === id)?.name ?? '') : 'Chosen automatically';
  return (
    <SettingsSection
      id="sales-products"
      title="Products and services"
      read={
        <>
          {FIELDS.map((f) => (
            <SettingRow key={f.key} label={f.label}>
              {name(p[f.key])}
            </SettingRow>
          ))}
          <SettingRow label="Inventory quantity tracking">On</SettingRow>
          <UnavailableRow label="Show SKU column" />
          <UnavailableRow label="Turn on price rules" />
        </>
      }
      editor={
        accounting && accounts.data
          ? (close) => <ItemDefaultsEditor p={p} accounts={accounts.data} close={close} />
          : undefined
      }
    />
  );
}

function ItemDefaultsEditor({
  p,
  accounts,
  close,
}: {
  p: Preferences;
  accounts: Account[];
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<ItemDefaultKey, string>>({
    itemIncomeAccountId: p.itemIncomeAccountId ?? '',
    itemCostAccountId: p.itemCostAccountId ?? '',
    itemInventoryAccountId: p.itemInventoryAccountId ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const choices = useMemo(
    () =>
      Object.fromEntries(
        FIELDS.map((f) => [f.key, itemDefaultChoices(accounts, f.types, p[f.key])]),
      ) as Record<ItemDefaultKey, Account[]>,
    [accounts, p],
  );
  return (
    <SectionEditor
      label="Products and services"
      close={close}
      errors={errors}
      setErrors={setErrors}
      onSave={async () => {
        const patch = changedPreferences(p, {
          itemIncomeAccountId: values.itemIncomeAccountId || null,
          itemCostAccountId: values.itemCostAccountId || null,
          itemInventoryAccountId: values.itemInventoryAccountId || null,
        });
        if (Object.keys(patch).length) await ds().savePreferences(patch);
        await queryClient.invalidateQueries({ queryKey: ['settings'] });
      }}
    >
      <p className="text-sm text-muted">
        New items start with these accounts. The income account applies to inventory and non-inventory
        products; services start with a service income account.
      </p>
      {FIELDS.map((f) => (
        <div key={f.key} className="max-w-sm">
          <Label htmlFor={f.id}>{f.label}</Label>
          <Select
            id={f.id}
            value={values[f.key]}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          >
            <option value="">Choose automatically</option>
            {choices[f.key].map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
      ))}
    </SectionEditor>
  );
}
