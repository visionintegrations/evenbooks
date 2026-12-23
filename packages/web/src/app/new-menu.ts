import type { SalesDocModules } from '@/data/sales-docs';
import type { Can } from '@/lib/permissions';
import { writeLock } from '@/lib/write-lock';

/**
 * "+ New" menu (spec section 2.1 / 2.3): classic four-column layout and order.
 * `compact` = shown in the "Show less" view. `available: false` = the engine does not support it yet; such
 * items are hidden unless planned features are shown (VITE_SHOW_PLANNED=true, off by default; set it for mockups and screenshots).
 */
export interface NewMenuItem {
  label: string;
  to: string;
  compact?: boolean;
  available: boolean;
  shortcut?: string; // registry id
  /** Needs this optional engine module (B2/B3, M7-3c); hidden when the engine answers 404 for it. */
  requires?: MenuModule;
}

/** Optional engine modules menu items can depend on. */
export type MenuModule = keyof SalesDocModules | 'purchaseOrders';
export type MenuModules = Partial<Record<MenuModule, boolean>>;

export interface NewMenuColumn {
  heading: 'Customers' | 'Vendors' | 'Employees' | 'Other';
  items: NewMenuItem[];
}

const n = (
  label: string,
  slug: string,
  available: boolean,
  extra: Partial<NewMenuItem> = {},
): NewMenuItem => ({
  label,
  to: `/new/${slug}`,
  available,
  ...extra,
});

export const NEW_MENU: NewMenuColumn[] = [
  {
    heading: 'Customers',
    items: [
      n('Invoice', 'invoice', true, { to: '/invoices/new', compact: true, shortcut: 'new-invoice' }),
      n('Receive payment', 'receive-payment', true, {
        to: '/receive-payment',
        compact: true,
        shortcut: 'receive-payment',
      }),
      n('Statement', 'statement', true, { to: '/statements/new', requires: 'statements' }),
      n('Estimate', 'estimate', true, {
        to: '/estimates/new',
        compact: true,
        shortcut: 'new-estimate',
        requires: 'estimates',
      }),
      n('Credit memo', 'credit-memo', true, { to: '/credit-memos/new' }),
      n('Sales receipt', 'sales-receipt', true, { to: '/sales-receipts/new', compact: true }),
      n('Refund receipt', 'refund-receipt', true, { to: '/refund-receipts/new' }),
      n('Delayed credit', 'delayed-credit', true, { to: '/delayed-credits/new', requires: 'delayed' }),
      n('Delayed charge', 'delayed-charge', true, { to: '/delayed-charges/new', requires: 'delayed' }),
      n('Add customer', 'customer', true),
    ],
  },
  {
    heading: 'Vendors',
    items: [
      n('Expense', 'expense', true, { to: '/expenses/new', compact: true, shortcut: 'new-expense' }),
      n('Check', 'check', true, { to: '/checks/new', compact: true, shortcut: 'new-check' }),
      n('Bill', 'bill', true, { to: '/bills/new', compact: true }),
      n('Pay bills', 'pay-bills', true, { to: '/pay-bills' }),
      n('Purchase order', 'purchase-order', true, {
        to: '/purchase-orders/new',
        requires: 'purchaseOrders',
      }),
      n('Vendor credit', 'vendor-credit', true, { to: '/vendor-credits/new' }),
      n('Credit card credit', 'credit-card-credit', true, { to: '/credit-card-credits/new' }),
      n('Print checks', 'print-checks', false),
      n('Add vendor', 'vendor', true),
    ],
  },
  {
    heading: 'Employees',
    items: [
      n('Single time activity', 'time-activity', true, { to: '/time/new', compact: true }),
      n('Weekly timesheet', 'weekly-timesheet', true, { to: '/time/timesheet' }),
      n('Add contractor', 'contractor', false),
    ],
  },
  {
    heading: 'Other',
    items: [
      n('Bank deposit', 'bank-deposit', true, { to: '/bank-deposits/new', compact: true }),
      n('Transfer', 'transfer', true, { to: '/transfers/new', compact: true }),
      n('Journal entry', 'journal-entry', true, { to: '/journal-entries/new', compact: true }),
      n('Inventory qty adjustment', 'inventory-adjustment', true, { to: '/inventory-adjustments/new' }),
      n('Pay down credit card', 'pay-down-credit-card', true, { to: '/pay-down-credit-card/new' }),
      n('Add product/service', 'product', true),
    ],
  },
];

/** Planned items are opt-in: only `VITE_SHOW_PLANNED=true` shows them. Anything else hides them. */
export function showPlannedFrom(value: string | undefined): boolean {
  return value === 'true';
}

export const SHOW_PLANNED: boolean = showPlannedFrom(import.meta.env.VITE_SHOW_PLANNED);

/** Items visible for a given view: compact/full × planned on/off × search text. Pure, for tests. */
/** Items that open no document route of their own (`/new/...`, time entry). */
const NEW_SUBJECTS: Record<string, string> = {
  '/new/customer': 'Customer',
  '/new/vendor': 'Vendor',
  '/new/product': 'Item',
  '/time/new': 'TimeActivity',
  '/time/timesheet': 'TimeActivity',
};

/** A statement is only printed or sent, so seeing customers is enough; the rest create something. */
function mayCreate(to: string, can: Can): boolean {
  if (to === '/statements/new') return can('Customer', 'View');
  const subject = NEW_SUBJECTS[to];
  return subject ? can(subject, 'Create') : !writeLock(to, can).buttons;
}

export function visibleNewMenu(
  columns: NewMenuColumn[],
  opts: { full: boolean; showPlanned: boolean; search: string; modules?: MenuModules; can?: Can },
): NewMenuColumn[] {
  const s = opts.search.trim().toLowerCase();
  return columns.map((col) => ({
    heading: col.heading,
    items: col.items.filter((i) => {
      if (!i.available && !opts.showPlanned) return false;
      if (opts.can && !mayCreate(i.to, opts.can)) return false;
      // Module-backed items need the module (unknown yet = hidden, unless planned items are shown).
      if (i.requires && !opts.modules?.[i.requires] && !opts.showPlanned) return false;
      if (s) return i.label.toLowerCase().includes(s);
      return opts.full || i.compact;
    }),
  }));
}
