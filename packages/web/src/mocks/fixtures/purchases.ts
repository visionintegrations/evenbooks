// MOCK DATA. Invented vendors, chart of accounts and items for the expense, bill and chart-of-accounts screens.
import type { Account, PurchaseProduct, Vendor } from '@/data/types';

const v = (id: string, displayName: string, mailingAddress: string): Vendor => ({
  id,
  displayName,
  company: displayName,
  mailingAddress: `${displayName}\n${mailingAddress}`,
  openBalance: 0,
  active: true,
  currency: 'USD',
});

export const VENDORS: Vendor[] = [
  v('v01', 'Lakeside Linen Supply', '400 Mill St\nSpringfield, IL 62701'),
  v('v02', 'Bright Spark Electric', '12 Volt Ave\nSpringfield, IL 62702'),
  v('v03', 'Prairie Paper Goods', '77 Fiber Rd\nDecatur, IL 62521'),
];

const a = (id: string, name: string, accountType: string, extra: Partial<Account> = {}): Account => ({
  id,
  name,
  code: '',
  accountType,
  detailType: null,
  parentId: null,
  description: '',
  active: true,
  balance: null,
  balanceSheet: [
    'cash',
    'bank',
    'accounts-receivable',
    'other-current-asset',
    'inventory',
    'fixed-asset',
    'accounts-payable',
    'credit-card',
    'other-current-liability',
    'long-term-liability',
    'equity',
  ].includes(accountType),
  system: false,
  ...extra,
});

export const ACCOUNTS: Account[] = [
  a('ba1', 'Business Checking', 'bank', { code: '1000', detailType: 'checking', balance: 4_791_340 }),
  a('ba2', 'Business Savings', 'bank', { code: '1010', detailType: 'savings', balance: 12_500_000 }),
  a('undeposited', 'Undeposited Funds', 'cash', {
    detailType: 'undeposited_funds',
    balance: 0,
    system: true,
  }),
  a('ar', 'Accounts Receivable (A/R)', 'accounts-receivable', { balance: 0, system: true }),
  a('inv1', 'Inventory Asset', 'inventory', { code: '1200', balance: 0 }),
  a('ap', 'Accounts Payable (A/P)', 'accounts-payable', { balance: 0, system: true }),
  a('cc1', 'Company Card', 'credit-card', { code: '2100', detailType: 'credit_card', balance: 0 }),
  a('custdep', 'Customer Deposits', 'other-current-liability', {
    code: '2300',
    detailType: 'other_current_liabilities',
    balance: 0,
  }),
  a('inc1', 'Event services', 'income', { detailType: 'service_fee_income' }),
  a('exp1', 'Rent', 'expense', { code: '6100', detailType: 'rent_or_lease_of_buildings' }),
  a('exp2', 'Office supplies', 'expense', { code: '6200', detailType: 'supplies_materials' }),
  a('exp3', 'Vehicle', 'expense', { code: '6300', detailType: 'auto' }),
  a('exp4', 'Fuel', 'expense', { parentId: 'exp3', detailType: 'auto' }),
  a('exp5', 'Linen rental', 'cost-of-goods-sold', { code: '5100', detailType: 'equipment_rental_cos' }),
  a('exp6', 'Bad debt', 'expense', { code: '6400', detailType: 'bad_debts' }),
];

export const PURCHASE_PRODUCTS: PurchaseProduct[] = [
  {
    id: 'p20',
    name: 'Folding chairs (case)',
    sku: 'CHR-CASE',
    description: 'Case of 10 folding chairs',
    cost: 18_500,
  },
  { id: 'p21', name: 'Table linen', sku: 'LIN-120', description: '120 in. round tablecloth', cost: 1_250 },
];
