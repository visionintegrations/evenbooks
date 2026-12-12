// MOCK DATA. Home dashboard widgets. Amounts are integer cents.

export const PROFIT_AND_LOSS_WIDGET = {
  period: 'This month',
  netIncome: 1_842_215,
  income: 4_918_640,
  expenses: 3_076_425,
  toReview: 11,
  priorNetIncome: 1_506_900,
};

export const EXPENSE_CATEGORIES = [
  { name: 'Cost of goods sold', amount: 1_104_220 },
  { name: 'Payroll expenses', amount: 862_500 },
  { name: 'Equipment rental', amount: 418_300 },
  { name: 'Vehicle expenses', amount: 296_140 },
  { name: 'Advertising & marketing', amount: 184_065 },
  { name: 'Other', amount: 211_200 },
];

export const INVOICES_WIDGET = {
  unpaidOverdue: 1_611_000,
  unpaidNotDue: 3_726_005,
  paidNotDeposited: 186_744,
  paidDeposited: 2_744_910,
  overdueCount: 4,
  openCount: 12,
};

// Last 12 months of sales, oldest first.
export const SALES_TREND = [
  { month: 'Jan', amount: 2_140_000 },
  { month: 'Feb', amount: 1_980_000 },
  { month: 'Mar', amount: 2_610_000 },
  { month: 'Apr', amount: 3_320_000 },
  { month: 'May', amount: 4_850_000 },
  { month: 'Jun', amount: 6_120_000 },
  { month: 'Jul', amount: 5_870_000 },
  { month: 'Aug', amount: 5_410_000 },
  { month: 'Sep', amount: 4_960_000 },
  { month: 'Oct', amount: 4_120_000 },
  { month: 'Nov', amount: 3_870_000 },
  { month: 'Dec', amount: 4_918_640 },
];

export const AR_AGING = [
  { bucket: 'Current', amount: 3_726_005 },
  { bucket: '1–30', amount: 721_000 },
  { bucket: '31–60', amount: 380_000 },
  { bucket: '61–90', amount: 0 },
  { bucket: '91 and over', amount: 510_000 },
];

export const AP_AGING = [
  { bucket: 'Current', amount: 1_284_300 },
  { bucket: '1–30', amount: 246_210 },
  { bucket: '31–60', amount: 0 },
  { bucket: '61–90', amount: 58_000 },
  { bucket: '91 and over', amount: 0 },
];
