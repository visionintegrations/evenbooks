/**
 * One place that switches off the actions a role can't take on a screen (a Read-only member, or a custom view-only
 * role). The route says which subject the screen is about; `Button` disables its primary and submit buttons and
 * `DropdownMenuItem` its changing commands. The engine still checks every request.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import { canWith, type Can } from '@/lib/permissions';

/** First path segment → the engine subject that screen changes. */
const SCREENS: Record<string, string> = {
  customers: 'Customer',
  estimates: 'SaleEstimate',
  invoices: 'SaleInvoice',
  sales: 'SaleInvoice',
  recurring: 'SaleInvoice',
  'delayed-charges': 'SaleInvoice',
  'delayed-credits': 'SaleInvoice',
  delayed: 'SaleInvoice',
  'sales-receipts': 'SaleReceipt',
  'credit-memos': 'CreditNote',
  'refund-receipts': 'CreditNote',
  'receive-payment': 'PaymentReceive',
  payments: 'PaymentReceive',
  deposits: 'PaymentReceive',
  vendors: 'Vendor',
  '1099': 'Vendor',
  expenses: 'Expense',
  checks: 'Expense',
  bills: 'Bill',
  'purchase-orders': 'Bill',
  'pay-bills': 'PaymentMade',
  'bill-payments': 'PaymentMade',
  'vendor-credits': 'VendorCredit',
  banking: 'Cashflow',
  rules: 'Cashflow',
  reconcile: 'Cashflow',
  register: 'Cashflow',
  'bank-deposits': 'Cashflow',
  transfers: 'Cashflow',
  'pay-down-credit-card': 'Cashflow',
  'credit-card-credits': 'Cashflow',
  'journal-entries': 'ManualJournal',
  'chart-of-accounts': 'Account',
  products: 'Item',
  'inventory-adjustments': 'InventoryAdjustment',
  projects: 'Project',
  'sales-tax': 'TaxRate',
};

/** Routes that open a new document although their path doesn't end in `/new`. */
const CREATE_SCREENS = ['receive-payment', 'pay-bills'];

export interface WriteLock {
  /** Disable primary and submit buttons. */
  buttons: boolean;
  /** Disable changing menu commands. */
  menus: boolean;
}

const OPEN: WriteLock = { buttons: false, menus: false };

export function writeLock(pathname: string, can: Can): WriteLock {
  const [screen = '', rest] = pathname.split('/').filter(Boolean);
  const subject = SCREENS[screen];
  if (!subject) return OPEN;
  const create = can(subject, 'Create');
  const edit = can(subject, 'Edit');
  const viewOnly = !create && !edit && !can(subject, 'Delete');
  if (rest === 'new' || CREATE_SCREENS.includes(screen)) return { buttons: !create, menus: viewOnly };
  // A saved document needs Edit to save it; a list's buttons are mostly "New …".
  return { buttons: rest ? !edit : viewOnly, menus: viewOnly };
}

const WriteLockContext = createContext<WriteLock>(OPEN);
export const useWriteLock = () => useContext(WriteLockContext);

export function WriteLockProvider({ pathname, children }: { pathname: string; children: ReactNode }) {
  const role = useQuery(q.abilities());
  // Nothing is locked while the role loads, so buttons don't flicker for people who may use them.
  const lock = role.data ? writeLock(pathname, canWith(role.data)) : OPEN;
  return <WriteLockContext.Provider value={lock}>{children}</WriteLockContext.Provider>;
}

const CHANGING =
  /^(add|adjust|apply|approve|cancel|categorize|close|convert|create|delete|duplicate|edit|email|exclude|import|make|mark|match|merge|new|pause|pay|receive|record|refund|reject|remove|reopen|resend|reset|resume|reverse|send|update|upload|void|write off|copy(?! link))\b/i;

const textOf = (node: ReactNode): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node)
    return textOf((node.props as { children?: ReactNode }).children);
  return '';
};

/** A menu command that changes something, judged by its label (View, Print, Export … stay). */
export const isChangingCommand = (children: ReactNode) => CHANGING.test(textOf(children).trim());
