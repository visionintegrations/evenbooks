import {
  BarChart3,
  Bookmark,
  Briefcase,
  Calculator,
  Clock,
  FolderKanban,
  Home,
  Landmark,
  LayoutGrid,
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
}

export interface NavHub {
  id: string;
  label: string;
  icon: LucideIcon;
  links: NavLink[];
  /** Pinned hubs render expanded in the sidebar (spec 0.1 point 3); others live under "More apps". */
  pinned: boolean;
}

/** Fixed top rail (spec 1.3). "+ New" is rendered separately above it. */
export const RAIL: (NavLink & { icon: LucideIcon })[] = [
  { label: 'Bookmarks', to: '/bookmarks', icon: Bookmark, planned: true },
  { label: 'Home', to: '/dashboard', icon: Home },
  { label: 'Reports', to: '/reports', icon: BarChart3 },
  { label: 'All apps', to: '/apps', icon: LayoutGrid, planned: true },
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
      { label: 'Receipts', to: '/receipts', planned: true },
      { label: 'Reconcile', to: '/reconcile', planned: true },
      { label: 'Rules', to: '/rules', planned: true },
      { label: 'Chart of accounts', to: '/chart-of-accounts', planned: true },
      { label: 'Recurring transactions', to: '/recurring', planned: true },
      { label: 'My accountant', to: '/my-accountant', planned: true },
    ],
  },
  {
    id: 'sales',
    label: 'Sales & Get Paid',
    icon: ShoppingBag,
    pinned: true,
    links: [
      { label: 'Overview', to: '/sales', planned: true },
      { label: 'All sales', to: '/sales/all', planned: true },
      { label: 'Invoices', to: '/invoices', planned: true },
      { label: 'Estimates', to: '/estimates', planned: true },
      { label: 'Products & services', to: '/products', planned: true },
      { label: 'Deposits', to: '/deposits', planned: true },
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
      { label: 'Expenses', to: '/expenses', planned: true },
      { label: 'Bills', to: '/bills', planned: true },
      { label: 'Bill payments', to: '/bill-payments', planned: true },
      { label: 'Purchase orders', to: '/purchase-orders', planned: true },
      { label: 'Vendors', to: '/vendors', planned: true },
    ],
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: FolderKanban,
    pinned: false,
    links: [{ label: 'Projects', to: '/projects', planned: true }],
  },
  {
    id: 'time',
    label: 'Time',
    icon: Clock,
    pinned: false,
    links: [{ label: 'Time entries', to: '/time', planned: true }],
  },
  {
    id: 'team',
    label: 'Team',
    icon: UsersRound,
    pinned: false,
    links: [{ label: 'Employees', to: '/team', planned: true }],
  },
  {
    id: 'taxes',
    label: 'Taxes',
    icon: Calculator,
    pinned: false,
    links: [
      { label: 'Sales tax', to: '/sales-tax', planned: true },
      { label: '1099 filings', to: '/1099', planned: true },
    ],
  },
  {
    id: 'budgets',
    label: 'Budgets',
    icon: PiggyBank,
    pinned: false,
    links: [{ label: 'Budgets', to: '/budgets', planned: true }],
  },
];

export const MORE_APPS_ICON = Briefcase;
