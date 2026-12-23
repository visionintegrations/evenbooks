import {
  BarChart3,
  Briefcase,
  Calculator,
  Clock,
  FolderKanban,
  Home,
  Landmark,
  PiggyBank,
  Receipt,
  ShoppingBag,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

export interface NavLink {
  label: string;
  to: string;
  /** Not built yet: route renders the "coming in Phase n" page. */
  planned?: boolean;
  /** Shown only to a role that has this ability (`useCan`). */
  requires?: { subject: string; action: string };
}

export interface NavHub {
  id: string;
  label: string;
  icon: LucideIcon;
  links: NavLink[];
  /** Pinned hubs render expanded in the sidebar (spec 0.1 point 3); others live under "More apps". */
  pinned: boolean;
}

export const VIEW_JOURNALS = { subject: 'ManualJournal', action: 'View' };

/** Fixed top rail (spec 1.3). "+ New" is rendered separately above it. */
export const RAIL: (NavLink & { icon: LucideIcon })[] = [
  { label: 'Home', to: '/dashboard', icon: Home },
  { label: 'Reports', to: '/reports', icon: BarChart3 },
];

/** Hubs in the spec's order (section 1.3 table). */
export const HUBS: NavHub[] = [
  {
    id: 'accounting',
    label: 'Accounting',
    icon: Landmark,
    pinned: true,
    links: [
      { label: 'Bank transactions', to: '/banking' },
      { label: 'Reconcile', to: '/reconcile' },
      { label: 'Rules', to: '/rules' },
      { label: 'Chart of accounts', to: '/chart-of-accounts' },
      { label: 'Journal entries', to: '/journal-entries', requires: VIEW_JOURNALS },
      { label: 'Recurring transactions', to: '/recurring' },
    ],
  },
  {
    id: 'sales',
    label: 'Sales & Get Paid',
    icon: ShoppingBag,
    pinned: true,
    links: [
      { label: 'Overview', to: '/sales' },
      { label: 'All sales', to: '/sales/all' },
      { label: 'Invoices', to: '/invoices' },
      { label: 'Estimates', to: '/estimates' },
      { label: 'Products & services', to: '/products' },
      { label: 'Deposits', to: '/deposits' },
    ],
  },
  {
    id: 'customers',
    label: 'Customer Hub',
    icon: Users,
    pinned: true,
    links: [{ label: 'Customers', to: '/customers' }],
  },
  {
    id: 'expenses',
    label: 'Expenses & Bills',
    icon: Receipt,
    pinned: true,
    links: [
      { label: 'Expenses', to: '/expenses' },
      { label: 'Bills', to: '/bills' },
      { label: 'Bill payments', to: '/bill-payments' },
      { label: 'Purchase orders', to: '/purchase-orders' },
      { label: 'Vendors', to: '/vendors' },
      { label: 'Mileage', to: '/mileage' },
    ],
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: FolderKanban,
    pinned: false,
    links: [{ label: 'Projects', to: '/projects' }],
  },
  {
    id: 'time',
    label: 'Time',
    icon: Clock,
    pinned: false,
    links: [
      { label: 'Time entries', to: '/time' },
      { label: 'Weekly timesheet', to: '/time/timesheet' },
    ],
  },
  {
    id: 'team',
    label: 'Team',
    icon: UsersRound,
    pinned: false,
    links: [{ label: 'Employees', to: '/team' }],
  },
  {
    id: 'taxes',
    label: 'Taxes',
    icon: Calculator,
    pinned: false,
    links: [
      { label: 'Sales tax', to: '/sales-tax' },
      { label: '1099 filings', to: '/1099' },
    ],
  },
  {
    id: 'budgets',
    label: 'Budgets',
    icon: PiggyBank,
    pinned: false,
    links: [{ label: 'Budgets', to: '/budgets' }],
  },
];

export const MORE_APPS_ICON = Briefcase;
