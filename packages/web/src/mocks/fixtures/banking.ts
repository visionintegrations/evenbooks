// MOCK DATA. Bank feed for the Bank transactions screen.

export interface BankAccount {
  id: string;
  name: string;
  mask: string;
  kind: 'bank' | 'credit_card';
  /** Integer cents. */
  bankBalance: number;
  booksBalance: number;
  updated: string;
}

export const BANK_ACCOUNTS: BankAccount[] = [
  {
    id: 'ba1',
    name: 'Business Checking',
    mask: '4521',
    kind: 'bank',
    bankBalance: 4_826_115,
    booksBalance: 4_791_340,
    updated: '12 min ago',
  },
  {
    id: 'ba2',
    name: 'Business Savings',
    mask: '7730',
    kind: 'bank',
    bankBalance: 12_500_000,
    booksBalance: 12_500_000,
    updated: '12 min ago',
  },
  {
    id: 'ba3',
    name: 'Business Credit Card',
    mask: '9014',
    kind: 'credit_card',
    bankBalance: -318_422,
    booksBalance: -295_010,
    updated: '2 hours ago',
  },
];

export type FeedStatus = 'review' | 'categorized' | 'excluded';

export interface MatchCandidate {
  id: string;
  label: string; // e.g. "Payment 1036 · Cedar Hall Venue"
  date: string;
  amount: number;
}

export interface FeedTxn {
  id: string;
  accountId: string;
  date: string;
  description: string;
  payee?: string;
  /** Integer cents; positive = Received (money in), negative = Spent (money out). */
  amount: number;
  status: FeedStatus;
  suggestion:
    | { kind: 'category'; category: string; rule?: string }
    | { kind: 'match'; candidates: MatchCandidate[] }
    | { kind: 'transfer'; account: string }
    | { kind: 'none' };
  /** Set when categorized: what it became. */
  result?: string;
}

const t = (p: FeedTxn): FeedTxn => p;

export const FEED: FeedTxn[] = [
  t({
    id: 'f01',
    accountId: 'ba1',
    date: '2026-12-10',
    description: 'DEPOSIT MOBILE 88213 CEDAR HALL VEN',
    amount: 524_000,
    status: 'review',
    payee: 'Cedar Hall Venue',
    suggestion: {
      kind: 'match',
      candidates: [
        { id: 'm1', label: 'Invoice 1036 · Cedar Hall Venue', date: '2026-11-28', amount: 524_000 },
      ],
    },
  }),
  t({
    id: 'f02',
    accountId: 'ba1',
    date: '2026-12-10',
    description: 'POS PURCHASE FUELSTOP #118 SPRINGFLD',
    amount: -8_642,
    status: 'review',
    payee: 'FuelStop',
    suggestion: { kind: 'category', category: 'Vehicle expenses:Fuel', rule: 'Fuel stations' },
  }),
  t({
    id: 'f03',
    accountId: 'ba1',
    date: '2026-12-09',
    description: 'ACH DEBIT PARTY SUPPLY WHOLESALE',
    amount: -146_210,
    status: 'review',
    payee: 'Party Supply Wholesale',
    suggestion: {
      kind: 'match',
      candidates: [
        { id: 'm2', label: 'Bill 4471 · Party Supply Wholesale', date: '2026-11-25', amount: 146_210 },
        { id: 'm3', label: 'Bill 4468 · Party Supply Wholesale', date: '2026-11-12', amount: 98_000 },
      ],
    },
  }),
  t({
    id: 'f04',
    accountId: 'ba1',
    date: '2026-12-09',
    description: 'ONLINE TRANSFER TO SAV XXXXX7730',
    amount: -1_000_000,
    status: 'review',
    suggestion: { kind: 'transfer', account: 'Business Savings' },
  }),
  t({
    id: 'f05',
    accountId: 'ba1',
    date: '2026-12-08',
    description: 'CITY UTILITIES WEB PMT',
    amount: -31_455,
    status: 'review',
    payee: 'City Utilities',
    suggestion: { kind: 'category', category: 'Utilities' },
  }),
  t({
    id: 'f06',
    accountId: 'ba1',
    date: '2026-12-08',
    description: 'CHECK 2214',
    amount: -60_000,
    status: 'review',
    suggestion: { kind: 'none' },
  }),
  t({
    id: 'f07',
    accountId: 'ba1',
    date: '2026-12-07',
    description: 'STRIPE TRANSFER ST-8X2KQ',
    amount: 186_744,
    status: 'review',
    payee: 'Card processor',
    suggestion: { kind: 'category', category: 'Sales', rule: 'Card payouts' },
  }),
  t({
    id: 'f08',
    accountId: 'ba1',
    date: '2026-12-06',
    description: 'HARDWARE DEPOT 0412',
    amount: -21_980,
    status: 'review',
    payee: 'Hardware Depot',
    suggestion: { kind: 'category', category: 'Repairs & maintenance' },
  }),
  t({
    id: 'f09',
    accountId: 'ba1',
    date: '2026-12-05',
    description: 'MONTHLY SERVICE FEE',
    amount: -1_500,
    status: 'review',
    payee: 'Bank',
    suggestion: { kind: 'category', category: 'Bank charges & fees', rule: 'Bank fees' },
  }),
  t({
    id: 'f10',
    accountId: 'ba1',
    date: '2026-12-04',
    description: 'DEPOSIT HARBORVIEW ROTARY',
    amount: 120_000,
    status: 'review',
    payee: 'Harborview Rotary Club',
    suggestion: {
      kind: 'match',
      candidates: [
        { id: 'm4', label: 'Invoice 1031 · Harborview Rotary Club', date: '2026-11-15', amount: 120_000 },
      ],
    },
  }),
  t({
    id: 'f11',
    accountId: 'ba1',
    date: '2026-12-03',
    description: 'INSURANCE PREMIUM AUTOPAY',
    amount: -48_900,
    status: 'categorized',
    payee: 'General Insurance Co-op',
    suggestion: { kind: 'category', category: 'Insurance' },
    result: 'Expense · Insurance',
  }),
  t({
    id: 'f12',
    accountId: 'ba1',
    date: '2026-12-02',
    description: 'DEPOSIT PATEL PHOTOGRAPHY',
    amount: 75_000,
    status: 'categorized',
    payee: 'Jordan Patel',
    suggestion: { kind: 'match', candidates: [] },
    result: 'Matched · Payment for Invoice 1029',
  }),
  t({
    id: 'f13',
    accountId: 'ba1',
    date: '2026-12-01',
    description: 'TRANSFER FROM CHECKING DUPLICATE',
    amount: -2_500,
    status: 'excluded',
    suggestion: { kind: 'none' },
  }),
  t({
    id: 'f14',
    accountId: 'ba3',
    date: '2026-12-09',
    description: 'SOFTWARE SUBSCRIPTION ANNUAL',
    amount: -24_000,
    status: 'review',
    payee: 'Cloud Office Suite',
    suggestion: { kind: 'category', category: 'Software & apps' },
  }),
  t({
    id: 'f15',
    accountId: 'ba3',
    date: '2026-12-07',
    description: 'DINER 22 MAIN ST',
    amount: -6_418,
    status: 'review',
    payee: 'Main Street Diner',
    suggestion: { kind: 'category', category: 'Meals' },
  }),
];

export const CATEGORY_OPTIONS = [
  'Advertising & marketing',
  'Bank charges & fees',
  'Equipment rental',
  'Insurance',
  'Meals',
  'Office supplies & software',
  'Repairs & maintenance',
  'Sales',
  'Software & apps',
  'Supplies & materials',
  'Utilities',
  'Vehicle expenses:Fuel',
  'Uncategorized Expense',
  'Uncategorized Income',
];

export const PAYEE_OPTIONS = [
  'Cedar Hall Venue',
  'City Utilities',
  'FuelStop',
  'Hardware Depot',
  'Party Supply Wholesale',
  'Main Street Diner',
  'Cloud Office Suite',
];
