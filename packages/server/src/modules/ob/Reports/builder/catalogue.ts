import { ACCOUNT_TYPE } from '@/constants/accounts';
import { TRANSACTION_TYPE_LABELS } from '../report.types';
import {
  CustomFieldEntityType,
  canAccessValues,
} from '../../CustomFields/customFields.utils';
import type { Catalogue, FieldDef, FilterKind, Source } from './spec';

/**
 * Evenbooks M7.4d: the fields each builder source offers. `sql` fields are
 * filtered in the database by the compiler; the rest are computed per row
 * and filtered in code (see compile.ts).
 */

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  cash: 'Cash',
  bank: 'Bank',
  'accounts-receivable': 'Accounts receivable (A/R)',
  inventory: 'Inventory',
  'other-current-asset': 'Other current assets',
  'fixed-asset': 'Fixed assets',
  'non-current-asset': 'Other assets',
  'accounts-payable': 'Accounts payable (A/P)',
  'credit-card': 'Credit card',
  'tax-payable': 'Tax payable',
  'other-current-liability': 'Other current liabilities',
  'long-term-liability': 'Long-term liabilities',
  'non-current-liability': 'Non-current liabilities',
  equity: 'Equity',
  income: 'Income',
  'other-income': 'Other income',
  'cost-of-goods-sold': 'Cost of goods sold',
  expense: 'Expenses',
  'other-expense': 'Other expense',
};

export const accountTypeLabel = (type: string): string =>
  ACCOUNT_TYPE_LABELS[type] ?? type;

const f = (
  key: string,
  label: string,
  type: FieldDef['type'],
  filter: FilterKind,
  groupable: boolean,
  extra: Partial<FieldDef> = {},
): FieldDef => ({
  key,
  label,
  type,
  filter,
  groupable,
  aggregations:
    type === 'money' || type === 'number' ? ['sum', 'count'] : ['count'],
  ...extra,
});

const TRANSACTION_TYPE_OPTIONS = Object.entries(TRANSACTION_TYPE_LABELS)
  .filter(([value]) => value !== 'ObYearEndClose' && value !== 'Journal')
  .map(([value, label]) => ({ value, label }));

const TRANSACTION_FIELDS: FieldDef[] = [
  f('date', 'Date', 'date', 'date', true),
  f('month', 'Month', 'text', 'none', true),
  f('transaction_type', 'Transaction type', 'text', 'enum', true, {
    options: [
      ...TRANSACTION_TYPE_OPTIONS,
      { value: 'CashflowTransaction', label: 'Bank transaction' },
    ],
  }),
  f('num', 'Num', 'text', 'text', false),
  f('account', 'Account', 'text', 'ids', true),
  f('account_type', 'Account type', 'text', 'enum', true, {
    options: Object.values(ACCOUNT_TYPE).map((value) => ({
      value,
      label: accountTypeLabel(value),
    })),
  }),
  f('contact', 'Name', 'text', 'ids', true),
  f('memo', 'Memo/Description', 'text', 'text', false),
  f('class', 'Class', 'text', 'ids', true),
  f('location', 'Location', 'text', 'ids', true),
  f('debit', 'Debit', 'money', 'number', false),
  f('credit', 'Credit', 'money', 'number', false),
  f('amount', 'Amount', 'money', 'number', false),
  f('net', 'Net (debit - credit)', 'money', 'number', false),
];

/** Transaction fields filtered in SQL (the rest are filtered in code after the read). */
export const TRANSACTION_SQL_FIELDS = new Set([
  'date',
  'transaction_type',
  'account',
  'account_type',
  'memo',
  'class',
  'location',
  'debit',
  'credit',
]);

const contactFields = (balanceLabel: string): FieldDef[] => [
  f('display_name', 'Name', 'text', 'text', true),
  f('company_name', 'Company name', 'text', 'text', true),
  f('email', 'Email', 'text', 'text', false),
  f('phone', 'Phone', 'text', 'text', false),
  f('city', 'Billing city', 'text', 'text', true),
  f('state', 'Billing state', 'text', 'text', true),
  f('currency_code', 'Currency', 'text', 'text', true),
  f('status', 'Status', 'text', 'enum', true, {
    options: [
      { value: 'active', label: 'Active' },
      { value: 'inactive', label: 'Inactive' },
    ],
  }),
  f('balance', balanceLabel, 'money', 'number', false),
];

const ITEM_FIELDS: FieldDef[] = [
  f('name', 'Product/Service', 'text', 'text', true),
  f('sku', 'SKU', 'text', 'text', false),
  f('item_type', 'Type', 'text', 'enum', true, {
    options: [
      { value: 'service', label: 'Service' },
      { value: 'inventory', label: 'Inventory' },
      { value: 'non-inventory', label: 'Non-inventory' },
    ],
  }),
  f('status', 'Status', 'text', 'enum', true, {
    options: [
      { value: 'active', label: 'Active' },
      { value: 'inactive', label: 'Inactive' },
    ],
  }),
  f('sell_price', 'Sales price', 'money', 'number', false),
  f('cost_price', 'Cost', 'money', 'number', false),
  f('quantity_on_hand', 'Qty on hand', 'number', 'number', false),
];

/** Every field a list source reads from its table column (all filtered in SQL). */
export const LIST_COLUMNS: Record<
  Exclude<Source, 'transactions'>,
  Record<string, string>
> = {
  customers: {
    display_name: 'displayName',
    company_name: 'companyName',
    email: 'email',
    phone: 'workPhone',
    city: 'billingAddressCity',
    state: 'billingAddressState',
    currency_code: 'currencyCode',
    status: 'active',
    balance: 'balance',
  },
  vendors: {
    display_name: 'displayName',
    company_name: 'companyName',
    email: 'email',
    phone: 'workPhone',
    city: 'billingAddressCity',
    state: 'billingAddressState',
    currency_code: 'currencyCode',
    status: 'active',
    balance: 'balance',
  },
  items: {
    name: 'name',
    sku: 'code',
    item_type: 'type',
    status: 'active',
    sell_price: 'sellPrice',
    cost_price: 'costPrice',
    quantity_on_hand: 'quantityOnHand',
  },
};

const BASE_FIELDS: Record<Source, FieldDef[]> = {
  transactions: TRANSACTION_FIELDS,
  customers: contactFields('Open balance'),
  vendors: contactFields('Open balance'),
  items: ITEM_FIELDS,
};

/** Custom field entity types each source reads values for. */
export const SOURCE_ENTITY_TYPES: Record<Source, string[]> = {
  // Values on the document the ledger line belongs to (reference_type = entity_type).
  transactions: [
    'SaleInvoice',
    'SaleReceipt',
    'CreditNote',
    'Bill',
    'Expense',
    'VendorCredit',
  ],
  customers: ['Customer'],
  vendors: ['Vendor'],
  items: ['Item'],
};

export interface CatalogueCustomField {
  id: number;
  name: string;
  dataType: string;
  options: string[] | null;
  active: boolean;
  entityTypes: string[];
}

export const customFieldKey = (id: number) => `cf_${id}`;

/** The source's custom field entity types whose values the caller may read (the record's View ability). */
export const readableEntityTypes = (
  source: Source,
  ability: { can: (action: string, subject: string) => boolean } | undefined,
): string[] =>
  SOURCE_ENTITY_TYPES[source].filter((t) =>
    canAccessValues(ability, t as CustomFieldEntityType, 'read'),
  );

/** The source's fields plus every active custom field used on one of its entity types. */
export const buildCatalogue = (
  source: Source,
  customFields: CatalogueCustomField[],
  /** Entity types the caller may read values of (default: all of the source's). */
  readable: string[] = SOURCE_ENTITY_TYPES[source],
): Catalogue => {
  const out: Catalogue = new Map(BASE_FIELDS[source].map((d) => [d.key, d]));
  const wanted = SOURCE_ENTITY_TYPES[source].filter((t) =>
    readable.includes(t),
  );
  customFields
    .filter((c) => c.active && c.entityTypes.some((t) => wanted.includes(t)))
    .forEach((c) => {
      const key = customFieldKey(c.id);
      const def: FieldDef =
        c.dataType === 'number'
          ? f(key, c.name, 'number', 'number', true)
          : c.dataType === 'date'
            ? f(key, c.name, 'date', 'date', true)
            : c.dataType === 'dropdown'
              ? f(key, c.name, 'text', 'enum', true, {
                  options: (c.options ?? []).map((o) => ({
                    value: o,
                    label: o,
                  })),
                })
              : f(key, c.name, 'text', 'text', true);
      out.set(key, { ...def, customFieldId: c.id });
    });
  return out;
};
