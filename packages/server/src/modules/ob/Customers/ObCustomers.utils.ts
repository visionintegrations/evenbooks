/**
 * Evenbooks A4: pure rules for payment terms, the sub-customer hierarchy, roll-up
 * reports and credit-limit warnings. No I/O here, so every rule is unit-tested.
 */
import * as moment from 'moment';

export enum ObCustomersError {
  PAYMENT_TERM_NOT_FOUND = 'PAYMENT_TERM_NOT_FOUND',
  PAYMENT_TERM_NAME_EXISTS = 'PAYMENT_TERM_NAME_EXISTS',
  PAYMENT_TERM_IN_USE = 'PAYMENT_TERM_IN_USE',
  PAYMENT_TERM_INVALID = 'PAYMENT_TERM_INVALID',
  PAYMENT_TERM_INACTIVE = 'PAYMENT_TERM_INACTIVE',
  PARENT_CUSTOMER_NOT_FOUND = 'PARENT_CUSTOMER_NOT_FOUND',
  PARENT_CUSTOMER_SELF = 'PARENT_CUSTOMER_SELF',
  PARENT_CUSTOMER_CYCLE = 'PARENT_CUSTOMER_CYCLE',
  SUB_CUSTOMER_DEPTH_EXCEEDED = 'SUB_CUSTOMER_DEPTH_EXCEEDED',
  SUB_CUSTOMER_CURRENCY_MISMATCH = 'SUB_CUSTOMER_CURRENCY_MISMATCH',
  TAX_EXEMPT_REASON_REQUIRED = 'TAX_EXEMPT_REASON_REQUIRED',
  CUSTOMER_HAS_SUB_CUSTOMERS = 'CUSTOMER_HAS_SUB_CUSTOMERS',
}

/** QuickBooks allows four levels of sub-customers below a top-level customer. */
export const MAX_SUB_CUSTOMER_DEPTH = 4;

/** Tax-exempt reason codes, modelled on the categories QuickBooks offers (our own wording). */
export const TAX_EXEMPT_REASONS = [
  'federal_government',
  'state_government',
  'local_government',
  'tribal_government',
  'charitable_organization',
  'religious_organization',
  'educational_organization',
  'hospital',
  'resale',
  'direct_pay_permit',
  'multiple_points_of_use',
  'direct_mail',
  'agricultural_production',
  'industrial_production',
  'foreign_diplomat',
  'other',
] as const;

export class ObRuleError extends Error {
  constructor(
    public readonly errorType: ObCustomersError,
    message?: string,
  ) {
    super(errorType + (message ? `: ${message}` : ''));
  }
}

export interface TermLike {
  id?: number;
  active?: boolean | number;
  type: 'days' | 'day_of_month' | string;
  dueDays?: number | null;
  dayOfMonth?: number | null;
  dueNextMonthWithinDays?: number | null;
}

const fmt = (m: moment.Moment) => m.format('YYYY-MM-DD');

/**
 * Due date a term gives for an invoice date (YYYY-MM-DD in, YYYY-MM-DD out).
 * - days: invoice date + N days (0 = due on receipt).
 * - day_of_month: day N of this month (clamped to month length); if the invoice date is
 *   past it or fewer than `dueNextMonthWithinDays` days before it, day N of next month.
 */
export function computeTermDueDate(
  term: TermLike,
  invoiceDate: string,
): string {
  const date = moment.utc(invoiceDate, 'YYYY-MM-DD');
  if (term.type === 'day_of_month') {
    const day = term.dayOfMonth || 1;
    const within = term.dueNextMonthWithinDays || 0;
    const dayIn = (m: moment.Moment) =>
      m.clone().date(Math.min(day, m.daysInMonth()));
    let due = dayIn(date.clone().startOf('month'));
    const daysUntil = due.diff(date, 'days');
    if (daysUntil < 0 || daysUntil < within) {
      due = dayIn(date.clone().startOf('month').add(1, 'month'));
    }
    return fmt(due);
  }
  return fmt(date.add(term.dueDays || 0, 'days'));
}

export interface ResolveDueDateInput {
  /** True when editing an existing invoice. */
  isEdit?: boolean;
  invoiceDate: string;
  /** Due date sent by the client; wins when given. */
  dueDate?: string | null;
  /** Term sent by the client: a number sets it, null clears it, undefined keeps/infers it. */
  dtoTermId?: number | null;
  oldInvoiceDate?: string | null;
  oldTermId?: number | null;
  oldDueDate?: string | null;
  customerTermId?: number | null;
  defaultTermId?: number | null;
  findTerm: (id: number) => TermLike | null;
}

/**
 * Resolves an invoice's due date and the term stored on it.
 *
 * Term on the invoice: the client's term (null clears it); else, on edit, the term
 * already on the invoice; else, on create, the customer's active term, then the active
 * company default. A newly chosen term must exist and be active (an inactive term that
 * is already on the invoice may stay).
 *
 * Due date: an explicit due date always wins (QuickBooks lets you override it). On
 * create it then stores only a term the client chose, since an inferred customer term
 * did not drive the date. On edit the term on the invoice is kept with it, as the
 * invoice's Terms field stays as the user left it.
 * Without an explicit due date, an edit keeps the existing due date unless the invoice
 * date or the term changed; then (and on create) the term sets it. With no term the
 * date is manual: the existing due date, else the invoice date.
 */
/** MySQL returns booleans as 0/1, so compare loosely; undefined means active. */
const isInactive = (t: TermLike) =>
  t.active !== undefined && t.active !== null && !t.active;

export function resolveInvoiceDueDate(input: ResolveDueDateInput): {
  dueDate: string;
  paymentTermId: number | null;
} {
  const { isEdit, findTerm } = input;
  const usable = (id?: number | null) => {
    const t = id ? findTerm(id) : null;
    return t && !isInactive(t) ? id : null;
  };

  if (typeof input.dtoTermId === 'number') {
    const t = findTerm(input.dtoTermId);
    if (!t) throw new ObRuleError(ObCustomersError.PAYMENT_TERM_NOT_FOUND);
    if (isInactive(t) && !(isEdit && input.dtoTermId === input.oldTermId)) {
      throw new ObRuleError(ObCustomersError.PAYMENT_TERM_INACTIVE);
    }
  }

  let termId: number | null;
  let chosen = false;
  if (input.dtoTermId === null) {
    termId = null;
    chosen = true;
  } else if (typeof input.dtoTermId === 'number') {
    termId = input.dtoTermId;
    chosen = true;
  } else if (isEdit) {
    termId = input.oldTermId || null;
  } else {
    termId =
      usable(input.customerTermId) || usable(input.defaultTermId) || null;
  }

  if (input.dueDate) {
    return {
      dueDate: input.dueDate,
      paymentTermId: isEdit || chosen ? termId : null,
    };
  }
  const changed =
    !isEdit ||
    input.invoiceDate !== input.oldInvoiceDate ||
    termId !== (input.oldTermId || null);
  const term = termId ? findTerm(termId) : null;

  if (isEdit && !changed && input.oldDueDate) {
    return { dueDate: input.oldDueDate, paymentTermId: termId };
  }
  if (term) {
    return {
      dueDate: computeTermDueDate(term, input.invoiceDate),
      paymentTermId: termId,
    };
  }
  return {
    dueDate: input.oldDueDate || input.invoiceDate,
    paymentTermId: null,
  };
}

/** Hard cap on any parent-chain walk (the real limit is MAX_SUB_CUSTOMER_DEPTH). */
export const MAX_CHAIN_WALK = 64;

/**
 * Ancestors of a customer, nearest first. Stops at a loop (`cyclic`) or after
 * MAX_CHAIN_WALK steps, so corrupt data can never hang a request.
 */
export function ancestorsOf(
  id: number,
  parents: Map<number, number | null>,
): { ids: number[]; cyclic: boolean } {
  const ids: number[] = [];
  const seen = new Set<number>([id]);
  let cur = parents.get(id);
  while (cur && ids.length < MAX_CHAIN_WALK) {
    if (seen.has(cur)) return { ids, cyclic: true };
    seen.add(cur);
    ids.push(cur);
    cur = parents.get(cur);
  }
  return { ids, cyclic: false };
}

/** Depth of a customer: 0 for top level. A looped chain is rejected. */
function depthOf(id: number, parents: Map<number, number | null>): number {
  const { ids, cyclic } = ancestorsOf(id, parents);
  if (cyclic) throw new ObRuleError(ObCustomersError.PARENT_CUSTOMER_CYCLE);
  return ids.length;
}

/** Height of the sub-tree below a customer: 0 when it has no sub-customers. */
function heightOf(
  id: number,
  parents: Map<number, number | null>,
  visiting: Set<number> = new Set(),
): number {
  if (visiting.has(id) || visiting.size >= MAX_CHAIN_WALK) {
    throw new ObRuleError(ObCustomersError.PARENT_CUSTOMER_CYCLE);
  }
  visiting.add(id);
  let height = 0;
  for (const [child, parent] of parents) {
    if (parent === id && child !== id) {
      height = Math.max(height, 1 + heightOf(child, parents, visiting));
    }
  }
  visiting.delete(id);
  return height;
}

/**
 * Validates making `parentId` the parent of `customerId`.
 * @param parents current customer → parent map (null for top level).
 */
export function validateParentAssignment(input: {
  customerId: number;
  parentId: number;
  parents: Map<number, number | null>;
  currency: (id: number) => string;
}) {
  const { customerId, parentId, parents } = input;
  if (customerId === parentId) {
    throw new ObRuleError(ObCustomersError.PARENT_CUSTOMER_SELF);
  }
  // The new parent must not sit below the customer.
  let cur: number | null | undefined = parentId;
  const seen = new Set<number>();
  while (cur && !seen.has(cur)) {
    if (cur === customerId) {
      throw new ObRuleError(ObCustomersError.PARENT_CUSTOMER_CYCLE);
    }
    seen.add(cur);
    cur = parents.get(cur);
  }
  const newDepth = depthOf(parentId, parents) + 1;
  if (newDepth + heightOf(customerId, parents) > MAX_SUB_CUSTOMER_DEPTH) {
    throw new ObRuleError(ObCustomersError.SUB_CUSTOMER_DEPTH_EXCEEDED);
  }
  if (input.currency(customerId) !== input.currency(parentId)) {
    throw new ObRuleError(ObCustomersError.SUB_CUSTOMER_CURRENCY_MISMATCH);
  }
}

export interface RollupCustomer {
  id: number;
  displayName: string;
  parentId: number | null;
}

export interface RollupNode<T = number> {
  id: number;
  displayName: string;
  parentId: number | null;
  depth: number;
  own: T;
  total: T;
  children: RollupNode<T>[];
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Nests customers under their parents. `total` = own + all sub-customers' totals.
 * The grand total sums each customer's own amount once.
 */
export function buildRollupTree(
  customers: RollupCustomer[],
  ownAmount: (id: number) => number,
  /** `keep`: customers shown with a zero balance too, even with `noneZero`. */
  options: { noneZero?: boolean; keep?: (id: number) => boolean } = {},
): { nodes: RollupNode[]; total: number } {
  const ids = new Set(customers.map((c) => c.id));
  const byParent = new Map<number | null, RollupCustomer[]>();
  for (const c of customers) {
    // A parent missing from the list (filtered out) makes the child top level.
    const key = c.parentId && ids.has(c.parentId) ? c.parentId : null;
    byParent.set(key, [...(byParent.get(key) || []), c]);
  }
  const build = (parentId: number | null, depth: number): RollupNode[] =>
    (byParent.get(parentId) || [])
      .map((c) => {
        const children = depth < 32 ? build(c.id, depth + 1) : [];
        const own = round(ownAmount(c.id) || 0);
        const total = round(own + children.reduce((s, n) => s + n.total, 0));
        return {
          id: c.id,
          displayName: c.displayName,
          parentId: c.parentId,
          depth,
          own,
          total,
          children,
        };
      })
      .filter(
        (n) =>
          !options.noneZero ||
          n.total !== 0 ||
          n.own !== 0 ||
          n.children.length > 0 ||
          !!options.keep?.(n.id),
      );
  const nodes = build(null, 0);
  const total = round(nodes.reduce((s, n) => s + n.total, 0));
  return { nodes, total };
}

export interface CreditChainEntry {
  id: number;
  displayName: string;
  creditLimit: number | null;
  /** Open balance including sub-customers. */
  openBalance: number;
}

/**
 * Credit-limit check for adding `amount` to the first customer in `chain` (the customer,
 * then its ancestors). Returns warnings only: QuickBooks warns, it does not block.
 */
export function creditCheck(input: {
  chain: CreditChainEntry[];
  amount: number;
}) {
  const warnings = input.chain
    .filter((c) => c.creditLimit !== null && c.creditLimit !== undefined)
    .map((c) => {
      const projected = round(c.openBalance + input.amount);
      return {
        customerId: c.id,
        displayName: c.displayName,
        creditLimit: c.creditLimit,
        openBalance: round(c.openBalance),
        projectedBalance: projected,
        overBy: round(projected - (c.creditLimit as number)),
      };
    })
    .filter((w) => w.overBy > 0);
  return { blocked: false, warnings };
}
