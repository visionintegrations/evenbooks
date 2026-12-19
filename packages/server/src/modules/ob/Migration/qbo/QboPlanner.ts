import { ACCOUNT_TYPES } from '@/constants/accounts';
import { QboResource } from './QboColumns';
import { QboSheetRow } from './QboSheet';
import {
  ParsedAccount,
  ParsedContact,
  ParsedItem,
  ParsedOpenItem,
  ParseOptions,
  RowError,
  parseQboRow,
} from './QboRows';
import { parseTermsName } from './QboValues';

/**
 * Evenbooks M1: resolves parsed QuickBooks rows against the company (pure; the service builds the index).
 * Decides create / update (already linked by external id) / match (same name, will be linked), and
 * resolves references (parents, accounts, customers, vendors, terms) to ids or to rows of the same file.
 */

export type PlanAction = 'create' | 'update' | 'match';

export interface IndexAccount {
  id: number;
  name: string;
  fullName: string;
  accountType: string;
  slug?: string | null;
  predefined?: boolean;
  code?: string | null;
  /** Evenbooks G38: false for an inactive account (transaction imports refuse those). */
  active?: boolean;
}

export interface IndexContact {
  id: number;
  displayName: string;
  fullName: string;
}

export interface MigrationIndex {
  baseCurrency: string;
  /** external id -> entity id, for this resource's entity type and source. */
  links: Map<string, number>;
  accounts: IndexAccount[];
  /** Customers (customers/invoices) or vendors (vendors/bills). */
  contacts: IndexContact[];
  /** external id -> contact id for the contact type of invoices/bills. */
  contactLinks: Map<string, number>;
  terms: Array<{ id: number; name: string }>;
  items: Array<{ id: number; name: string }>;
  /** `documentNumberKey` of the invoice or bill -> document id */
  documentNumbers: Map<string, number>;
}

/**
 * The key a document number is unique under: invoice numbers in the whole
 * company, bill numbers per vendor. Case is ignored, as the database does.
 */
export const documentNumberKey = (
  number: string,
  vendor?: number | string,
): string => {
  const key = lower(String(number).trim());
  return vendor === undefined ? key : `${vendor}:${key}`;
};

/** A reference to a record that exists (`id`) or is created by an earlier row of the same file (`key`). */
export type Ref = { id: number } | { key: string };

export interface PlannedRow {
  row: number;
  key: string;
  action: PlanAction | null;
  entityId?: number;
  /** Matched/linked accounts that the engine predefines are only linked, never edited. */
  linkOnly?: boolean;
  errors: RowError[];
  warnings: string[];
  data: any;
  refs: Record<string, Ref | undefined>;
  /** Terms to create before the commit (customers). */
  createTerm?: { name: string; dueDays: number };
}

const lower = (s: string) => s.trim().toLowerCase();
const PARENT_TYPE = new Map(ACCOUNT_TYPES.map((t) => [t.key, t.parentType]));

const SYSTEM_ACCOUNT_SLUGS: Record<string, string> = {
  opening_balance_equity: 'opening-balance-equity',
  retained_earnings: 'retained-earnings',
  undeposited_funds: 'undeposited-funds',
};

const err = (code: string, message: string, field?: string): RowError => ({
  code,
  message,
  ...(field ? { field } : {}),
});

/** Parses every sheet row and flags duplicate natural keys within the file. */
function parseAll(
  resource: QboResource,
  rows: QboSheetRow[],
  options: ParseOptions,
): PlannedRow[] {
  const seen = new Map<string, number>();
  const caseInsensitive = resource !== 'invoices';
  return rows.map(({ row, cells }) => {
    const parsed = parseQboRow(resource, cells, options);
    const planned: PlannedRow = {
      row,
      key: parsed.key,
      action: null,
      errors: [...parsed.errors],
      warnings: [...parsed.warnings],
      data: parsed.data,
      refs: {},
    };
    if (parsed.key) {
      const k = caseInsensitive ? lower(parsed.key) : parsed.key;
      if (seen.has(k)) {
        planned.errors.push(
          err(
            'DUPLICATE_ROW',
            `Same ${resource.slice(0, -1)} as row ${seen.get(k)}.`,
          ),
        );
      } else seen.set(k, row);
    }
    return planned;
  });
}

const isValid = (r: PlannedRow) => r.errors.length === 0 && r.data;

function decideAction(
  r: PlannedRow,
  index: MigrationIndex,
  existsById: (id: number) => boolean,
  match: () => number | undefined,
) {
  const linked = index.links.get(r.key);
  if (linked !== undefined && existsById(linked)) {
    r.action = 'update';
    r.entityId = linked;
    return;
  }
  const matched = match();
  if (matched !== undefined) {
    r.action = 'match';
    r.entityId = matched;
  } else {
    r.action = 'create';
  }
}

function planAccounts(rows: PlannedRow[], index: MigrationIndex) {
  const byId = new Map(index.accounts.map((a) => [a.id, a]));
  const byFullName = new Map(index.accounts.map((a) => [lower(a.fullName), a]));
  const byName = new Map(index.accounts.map((a) => [lower(a.name), a]));
  const byCode = new Map(
    index.accounts.filter((a) => a.code).map((a) => [String(a.code), a]),
  );
  const fileRows = new Map(rows.map((r) => [lower(r.key), r]));
  const fileNames = new Map<string, number>();
  const fileCodes = new Map<string, number>();

  for (const r of rows) {
    if (!isValid(r)) continue;
    const d = r.data as ParsedAccount;
    decideAction(
      r,
      index,
      (id) => byId.has(id),
      () => {
        const exact = byFullName.get(lower(d.fullName));
        if (exact) return exact.id;
        if (d.parentPath.length) return undefined;
        const slug = d.detailType && SYSTEM_ACCOUNT_SLUGS[d.detailType];
        if (slug) {
          const sys = index.accounts.find((a) => a.slug === slug);
          if (sys) return sys.id;
        }
        if (
          d.accountType === 'accounts-receivable' ||
          d.accountType === 'accounts-payable'
        ) {
          const same = index.accounts.filter(
            (a) => a.accountType === d.accountType,
          );
          if (same.length === 1) return same[0].id;
        }
        return undefined;
      },
    );
    const existing =
      r.entityId !== undefined ? byId.get(r.entityId) : undefined;
    if (existing && existing.accountType !== d.accountType) {
      r.errors.push(
        err(
          'ACCOUNT_TYPE_CONFLICT',
          `"${existing.fullName}" already exists as a ${existing.accountType} account; account types cannot be changed.`,
          'type',
        ),
      );
    }
    r.linkOnly = r.action === 'match' || Boolean(existing?.predefined);
    if (!r.linkOnly) {
      const sameName = byName.get(lower(d.name));
      if (sameName && sameName.id !== existing?.id) {
        r.errors.push(
          err(
            'ACCOUNT_NAME_EXISTS',
            `Another account is already named "${d.name}" (${sameName.fullName}); account names must be unique.`,
            'name',
          ),
        );
      }
      const firstName = fileNames.get(lower(d.name));
      if (firstName !== undefined) {
        r.errors.push(
          err(
            'ACCOUNT_NAME_EXISTS',
            `Row ${firstName} uses the account name "${d.name}" too; account names must be unique.`,
            'name',
          ),
        );
      } else fileNames.set(lower(d.name), r.row);
    }
    if (d.code) {
      const sameCode = byCode.get(d.code);
      if (sameCode && sameCode.id !== existing?.id) {
        r.errors.push(
          err(
            'ACCOUNT_CODE_EXISTS',
            `Account number ${d.code} is used by "${sameCode.fullName}".`,
            'code',
          ),
        );
      }
      const firstCode = fileCodes.get(d.code);
      if (firstCode !== undefined) {
        r.errors.push(
          err(
            'ACCOUNT_CODE_EXISTS',
            `Row ${firstCode} uses account number ${d.code} too.`,
            'code',
          ),
        );
      } else fileCodes.set(d.code, r.row);
    }
    if (d.parentPath.length && !r.linkOnly) {
      const parentFull = d.parentPath.join(':');
      const inFile = fileRows.get(lower(parentFull));
      const inBooks = byFullName.get(lower(parentFull));
      let parentType: string | undefined;
      if (inFile) {
        if (!inFile.data) {
          r.errors.push(
            err(
              'PARENT_INVALID',
              `The parent account "${parentFull}" (row ${inFile.row}) has errors.`,
              'name',
            ),
          );
        } else {
          parentType = (inFile.data as ParsedAccount).accountType;
          r.refs.parent = { key: inFile.key };
        }
      } else if (inBooks) {
        parentType = inBooks.accountType;
        r.refs.parent = { id: inBooks.id };
      } else {
        r.errors.push(
          err(
            'PARENT_NOT_FOUND',
            `Parent account "${parentFull}" was not found.`,
            'name',
          ),
        );
      }
      if (parentType && parentType !== d.accountType) {
        r.errors.push(
          err(
            'PARENT_TYPE_MISMATCH',
            'A sub-account must have the same account type as its parent.',
            'type',
          ),
        );
      }
    }
  }
}

function resolveTerms(
  r: PlannedRow,
  terms: string | undefined,
  index: MigrationIndex,
) {
  if (!terms) return;
  const found = index.terms.find((t) => lower(t.name) === lower(terms));
  if (found) {
    r.refs.term = { id: found.id };
    return;
  }
  const parsed = parseTermsName(terms);
  if (parsed) {
    r.createTerm = { name: terms.trim(), dueDays: parsed.dueDays };
    r.refs.term = { key: terms.trim() };
    r.warnings.push(`Terms "${terms}" will be created.`);
  } else {
    r.errors.push(
      err(
        'TERMS_NOT_FOUND',
        `Terms "${terms}" do not exist; create them first.`,
        'terms',
      ),
    );
  }
}

function planContacts(
  rows: PlannedRow[],
  index: MigrationIndex,
  kind: 'customer' | 'vendor',
) {
  const byId = new Map(index.contacts.map((c) => [c.id, c]));
  const byFullName = new Map(index.contacts.map((c) => [lower(c.fullName), c]));
  const fileRows = new Map(rows.map((r) => [lower(r.key), r]));
  for (const r of rows) {
    if (!isValid(r)) continue;
    const d = r.data as ParsedContact;
    if (
      d.currency &&
      d.currency.toUpperCase() !== index.baseCurrency.toUpperCase()
    ) {
      r.errors.push(
        err(
          'CURRENCY_NOT_SUPPORTED',
          `Only the home currency (${index.baseCurrency}) can be imported.`,
          'currency',
        ),
      );
    }
    decideAction(
      r,
      index,
      (id) => byId.has(id),
      () => byFullName.get(lower(d.fullName))?.id,
    );
    if (kind === 'customer') {
      resolveTerms(r, d.terms, index);
      if (d.parentPath.length) {
        const parentFull = d.parentPath.join(':');
        const inFile = fileRows.get(lower(parentFull));
        const inBooks = byFullName.get(lower(parentFull));
        if (inFile && inFile.row !== r.row) {
          if (!inFile.data) {
            r.errors.push(
              err(
                'PARENT_INVALID',
                `The parent customer "${parentFull}" (row ${inFile.row}) has errors.`,
                'name',
              ),
            );
          } else r.refs.parent = { key: inFile.key };
        } else if (inBooks) r.refs.parent = { id: inBooks.id };
        else {
          r.errors.push(
            err(
              'PARENT_NOT_FOUND',
              `Parent customer "${parentFull}" was not found.`,
              'name',
            ),
          );
        }
      }
    }
  }
}

function planItems(rows: PlannedRow[], index: MigrationIndex) {
  const byFullName = new Map(index.accounts.map((a) => [lower(a.fullName), a]));
  const byId = new Set(index.items.map((i) => i.id));
  const byName = new Map(index.items.map((i) => [lower(i.name), i]));
  const bySlug = (slug: string) => index.accounts.find((a) => a.slug === slug);

  const account = (
    r: PlannedRow,
    field: string,
    name: string | undefined,
    check: (a: IndexAccount) => boolean,
    label: string,
    fallbackSlug?: string,
  ) => {
    const found = name
      ? byFullName.get(lower(name))
      : fallbackSlug
        ? bySlug(fallbackSlug)
        : undefined;
    if (!name && !found) return;
    if (!found) {
      r.errors.push(
        err(
          'ACCOUNT_NOT_FOUND',
          `Account "${name}" was not found; import the chart of accounts first.`,
          field,
        ),
      );
    } else if (!check(found)) {
      r.errors.push(
        err(
          'ACCOUNT_TYPE_INVALID',
          `"${found.fullName}" is not ${label}.`,
          field,
        ),
      );
    } else r.refs[field] = { id: found.id };
  };

  for (const r of rows) {
    if (!isValid(r)) continue;
    const d = r.data as ParsedItem;
    decideAction(
      r,
      index,
      (id) => byId.has(id),
      () => byName.get(lower(d.name))?.id,
    );
    if (d.sellable) {
      account(
        r,
        'incomeAccount',
        d.incomeAccount,
        (a) => PARENT_TYPE.get(a.accountType) === 'income',
        'an income account',
      );
    }
    const inventory = d.type === 'inventory';
    if (d.purchasable || inventory) {
      account(
        r,
        'expenseAccount',
        d.expenseAccount,
        (a) => PARENT_TYPE.get(a.accountType) === 'expense',
        'an expense or cost of goods sold account',
        inventory ? 'cost-of-goods-sold' : undefined,
      );
    }
    if (inventory) {
      account(
        r,
        'inventoryAccount',
        d.inventoryAccount,
        (a) => a.accountType === 'inventory',
        'an inventory asset account',
        'inventory-asset',
      );
    }
  }
}

function planOpenItems(
  rows: PlannedRow[],
  index: MigrationIndex,
  kind: 'invoice' | 'bill',
) {
  const byFullName = new Map(index.contacts.map((c) => [lower(c.fullName), c]));
  const contactLabel = kind === 'invoice' ? 'Customer' : 'Vendor';
  const numbers = new Map<string, number>();
  for (const r of rows) {
    if (!isValid(r)) continue;
    const d = r.data as ParsedOpenItem;
    const contactId =
      index.contactLinks.get(d.contactName) ??
      byFullName.get(lower(d.contactName))?.id;
    if (contactId === undefined) {
      r.errors.push(
        err(
          `${contactLabel.toUpperCase()}_NOT_FOUND`,
          `${contactLabel} "${d.contactName}" was not found; import ${contactLabel.toLowerCase()}s first.`,
          kind === 'invoice' ? 'customer' : 'vendor',
        ),
      );
    } else r.refs.contact = { id: contactId };

    if (kind === 'bill') {
      d.number = d.number || `QB-${d.date.replace(/-/g, '')}-${d.openCents}`;
    }
    const linked = index.links.get(r.key);
    const numberKey =
      kind === 'bill'
        ? documentNumberKey(d.number, contactId ?? lower(d.contactName))
        : documentNumberKey(d.number);
    const existingDoc = index.documentNumbers.get(numberKey);
    decideAction(
      r,
      index,
      () => true,
      () => undefined,
    );
    if (
      existingDoc !== undefined &&
      (r.action === 'create' || existingDoc !== linked)
    ) {
      r.errors.push(
        err(
          kind === 'invoice' ? 'INVOICE_NUMBER_EXISTS' : 'BILL_NUMBER_EXISTS',
          `${kind === 'invoice' ? 'Invoice' : 'Bill'} number ${d.number} is already used.`,
          'num',
        ),
      );
    }
    const first = numbers.get(numberKey);
    if (first !== undefined) {
      r.errors.push(
        err(
          'DUPLICATE_NUMBER',
          `Row ${first} has the same number ${d.number}.`,
          'num',
        ),
      );
    } else numbers.set(numberKey, r.row);
    if (kind === 'invoice' && d.terms) {
      const term = index.terms.find((t) => lower(t.name) === lower(d.terms));
      if (term) r.refs.term = { id: term.id };
      else
        r.warnings.push(
          `Terms "${d.terms}" do not exist; the due date is kept as exported.`,
        );
    }
  }
}

/** A row whose parent (a row of the same file) has errors cannot be committed either. */
function failChildrenOfInvalidParents(rows: PlannedRow[]) {
  const byKey = new Map(rows.map((r) => [lower(r.key), r]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows) {
      const ref = r.refs.parent;
      if (!ref || !('key' in ref) || r.errors.length) continue;
      const parent = byKey.get(lower(ref.key));
      if (parent && parent.errors.length) {
        r.errors.push(
          err(
            'PARENT_INVALID',
            `The parent "${parent.key}" (row ${parent.row}) has errors.`,
            'name',
          ),
        );
        changed = true;
      }
    }
  }
}

/** Parses and resolves a sheet. Rows keep file order; each has its errors, warnings and action. */
export function planQboRows(
  resource: QboResource,
  rows: QboSheetRow[],
  index: MigrationIndex,
  options: ParseOptions = {},
): PlannedRow[] {
  const planned = parseAll(resource, rows, options);
  switch (resource) {
    case 'accounts':
      planAccounts(planned, index);
      break;
    case 'customers':
      planContacts(planned, index, 'customer');
      break;
    case 'vendors':
      planContacts(planned, index, 'vendor');
      break;
    case 'items':
      planItems(planned, index);
      break;
    case 'invoices':
      planOpenItems(planned, index, 'invoice');
      break;
    case 'bills':
      planOpenItems(planned, index, 'bill');
      break;
  }
  failChildrenOfInvalidParents(planned);
  for (const r of planned) if (r.errors.length) r.action = null;
  return planned;
}

/** Commit order: parents before children (accounts, customers), otherwise file order. */
export const commitOrder = (rows: PlannedRow[]): PlannedRow[] =>
  [...rows].sort(
    (a, b) =>
      (a.data?.parentPath?.length ?? 0) - (b.data?.parentPath?.length ?? 0) ||
      a.row - b.row,
  );
