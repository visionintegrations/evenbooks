/**
 * P10a (ADR-0003, design/p10a-api-keys-compat.md): companies that turned on the classic branches or warehouses
 * feature must send a branch / warehouse on every document the engine validates (`Branches/subscribers/Validators`,
 * `Warehouses/subscribers/Validators`). The new app has no such fields, so `request()` calls
 * `withClassicDefaults()` and this module fills in the primary branch and warehouse where the body has none.
 *
 * - One boot read per session decides whether either feature is on; off (or unreadable) = bodies pass unchanged.
 * - Edits keep the document's own branch and warehouse (read first), so a save never moves a document.
 * - Engine-built documents (recurring runs, progress invoices, bank-feed adds, ...) don't pass through here.
 */
import { withAppName } from '@/lib/app-name';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Body = Record<string, unknown>;

/** Where the fields go in a body. */
type Target = 'root' | 'payment' | 'payments' | 'contact';
interface Rule {
  target: Target;
  /** The warehouses validators check this document type too. */
  warehouse: boolean;
  /** Engine path to read an existing document on edit (`{id}`), when there is one. */
  read?: string;
}

const both = (read?: string): Rule => ({ target: 'root', warehouse: true, read });
const branch = (read?: string): Rule => ({ target: 'root', warehouse: false, read });

/** Base paths (no trailing `/{id}`). An edit is the same path plus `/{param}`. */
const RULES: Record<string, Rule> = {
  '/api/sale-invoices': both('/api/sale-invoices/{id}'),
  '/api/ob/sale-invoices': both('/api/sale-invoices/{id}'),
  '/api/sale-receipts': both('/api/sale-receipts/{id}'),
  '/api/sale-estimates': both('/api/sale-estimates/{id}'),
  '/api/credit-notes': both('/api/credit-notes/{id}'),
  '/api/bills': both('/api/bills/{id}'),
  '/api/ob/bills': both('/api/bills/{id}'),
  '/api/vendor-credits': both('/api/vendor-credits/{id}'),
  '/api/inventory-adjustments/quick': both(),
  // The engine saves a refund receipt as a credit note, which the warehouses validator checks too.
  '/api/ob/refund-receipts': both(),
  '/api/payments-received': branch('/api/payments-received/{id}'),
  '/api/bill-payments': branch('/api/bill-payments/{id}'),
  '/api/expenses': branch('/api/expenses/{id}'),
  '/api/ob/expenses': branch('/api/expenses/{id}'),
  '/api/manual-journals': branch('/api/manual-journals/{id}'),
  '/api/banking/transactions': branch(),
  '/api/credit-notes/{creditNoteId}/refunds': branch(),
  '/api/vendor-credits/{vendorCreditId}/refund': branch(),
  '/api/ob/bank-deposits': branch(),
  '/api/ob/transfers': branch(),
  '/api/ob/credit-card-credits': branch(),
  '/api/ob/customer-deposits': branch(),
  '/api/ob/receive-payment': { target: 'payment', warehouse: false },
  '/api/ob/pay-bills': { target: 'payments', warehouse: false },
};
/** Customers and vendors need a branch only for an opening balance, and only when created here. */
const CONTACTS = new Set(['/api/customers', '/api/vendors']);

export interface Match {
  rule: Rule;
  /** The `{param}` name when the path is an edit of one document. */
  editParam: string | null;
}

/** The rule for a write to `url`, or null when the call carries no document the validators check. */
export function matchDocumentPath(method: Method, url: string): Match | null {
  if (method !== 'POST' && method !== 'PUT') return null;
  if (RULES[url]) return { rule: RULES[url], editParam: null };
  if (method === 'POST' && CONTACTS.has(url)) {
    return { rule: { target: 'contact', warehouse: false }, editParam: null };
  }
  const edit = /^(.*)\/\{([A-Za-z]+)\}$/.exec(url);
  const base = edit?.[1] ? RULES[edit[1]] : undefined;
  if (edit?.[2] && base?.target === 'root') return { rule: base, editParam: edit[2] };
  return null;
}

export interface ClassicDefaults {
  branchId: number | null;
  warehouseId: number | null;
}

const isObj = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (b: Body, camel: string, snake: string) =>
  (b[camel] !== undefined && b[camel] !== null && b[camel] !== '') ||
  (b[snake] !== undefined && b[snake] !== null && b[snake] !== '');

function fillOne(doc: Body, d: ClassicDefaults, warehouse: boolean): Body {
  const out = { ...doc };
  if (d.branchId !== null && !has(out, 'branchId', 'branch_id')) out.branchId = d.branchId;
  if (warehouse && d.warehouseId !== null && !has(out, 'warehouseId', 'warehouse_id')) {
    out.warehouseId = d.warehouseId;
  }
  return out;
}

/** Pure: the body with the defaults filled in where it has none. Never overwrites a value already there. */
export function fillDocument(body: unknown, rule: Rule, d: ClassicDefaults): unknown {
  if (!isObj(body)) return body;
  switch (rule.target) {
    case 'root':
      return fillOne(body, d, rule.warehouse);
    case 'payment':
      return isObj(body.payment) ? { ...body, payment: fillOne(body.payment, d, false) } : body;
    case 'payments':
      return Array.isArray(body.payments)
        ? { ...body, payments: body.payments.map((p) => (isObj(p) ? fillOne(p, d, false) : p)) }
        : body;
    case 'contact': {
      const opening = Number(body.openingBalance ?? body.opening_balance ?? 0);
      if (!opening || d.branchId === null) return body;
      if (has(body, 'openingBalanceBranchId', 'opening_balance_branch_id')) return body;
      return { ...body, openingBalanceBranchId: d.branchId };
    }
  }
}

// --- Engine reads (cached per session) ------------------------------------------------------------------------

export type Get = (url: string, path?: Record<string, string | number>) => Promise<unknown>;

export interface ClassicState {
  branches: boolean;
  warehouses: boolean;
  defaults: ClassicDefaults;
}

const OFF: ClassicState = {
  branches: false,
  warehouses: false,
  defaults: { branchId: null, warehouseId: null },
};

interface Feature {
  name?: string;
  isAccessible?: boolean;
}
interface Place {
  id?: number;
  primary?: boolean;
}

const listOf = (r: unknown): Place[] => {
  if (Array.isArray(r)) return r as Place[];
  if (isObj(r)) {
    for (const k of ['data', 'branches', 'warehouses']) if (Array.isArray(r[k])) return r[k] as Place[];
  }
  return [];
};
const primaryId = (rows: Place[]): number | null => (rows.find((r) => r.primary) ?? rows[0])?.id ?? null;

let statePromise: Promise<ClassicState> | null = null;

/** Which classic features are on and the primary branch / warehouse. Unreadable = off (retried next call). */
export function classicState(get: Get): Promise<ClassicState> {
  statePromise ??= (async () => {
    const boot = (await get('/api/dashboard/boot')) as { features?: Feature[] } | null;
    const on = (name: string) => Boolean(boot?.features?.some((f) => f.name === name && f.isAccessible));
    const branches = on('branches');
    const warehouses = on('warehouses');
    const [b, w] = await Promise.all([
      branches ? get('/api/branches').then(listOf) : Promise.resolve([]),
      warehouses ? get('/api/warehouses').then(listOf) : Promise.resolve([]),
    ]);
    return { branches, warehouses, defaults: { branchId: primaryId(b), warehouseId: primaryId(w) } };
  })().catch(() => {
    statePromise = null;
    return OFF;
  });
  return statePromise;
}

export function resetClassicFeatures(): void {
  statePromise = null;
}

/** Tests: start from a known state (the global test setup marks both features off). */
export function primeClassicFeatures(state: ClassicState = OFF): void {
  statePromise = Promise.resolve(state);
}

/**
 * The body to send for a write to `url`: unchanged unless it is a document and the company has branches or
 * warehouses on. On an edit, the document's own branch / warehouse win over the primary ones.
 */
export async function withClassicDefaults(
  method: Method,
  url: string,
  body: unknown,
  path: Record<string, string | number> | undefined,
  get: Get,
): Promise<unknown> {
  const match = matchDocumentPath(method, url);
  if (!match || !isObj(body)) return body;
  const state = await classicState(get);
  if (!state.branches && !state.warehouses) return body;
  let d = state.defaults;
  const id = match.editParam ? path?.[match.editParam] : undefined;
  if (id !== undefined && match.rule.read) {
    try {
      const raw = (await get(match.rule.read, { id })) as Body | null;
      const doc = isObj(raw?.data) ? (raw.data as Body) : (raw ?? {});
      d = {
        branchId: typeof doc.branchId === 'number' ? doc.branchId : d.branchId,
        warehouseId: typeof doc.warehouseId === 'number' ? doc.warehouseId : d.warehouseId,
      };
    } catch {
      // Keep the primary ones; the engine still validates.
    }
  }
  return fillDocument(body, match.rule, {
    branchId: state.branches ? d.branchId : null,
    warehouseId: state.warehouses ? d.warehouseId : null,
  });
}

/** The one-line Settings notice (Advanced), or null when neither classic feature is on. */
export function classicNotice(s: Pick<ClassicState, 'branches' | 'warehouses'>): string | null {
  if (s.branches && s.warehouses) {
    return withAppName(
      'This company has the classic branches and warehouses features on. Evenbooks records new transactions in the primary branch and warehouse.',
    );
  }
  if (s.branches) {
    return withAppName(
      'This company has the classic branches feature on. Evenbooks records new transactions in the primary branch.',
    );
  }
  if (s.warehouses) {
    return withAppName(
      'This company has the classic warehouses feature on. Evenbooks records new transactions in the primary warehouse.',
    );
  }
  return null;
}
