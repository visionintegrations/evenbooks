// MOCK DATA. Profit and Loss for the report viewer. Amounts are integer cents for the
// current period and the previous period (for "Compare another period").

export interface PnlAccountRow {
  account: string;
  current: number;
  previous: number;
  children?: PnlAccountRow[];
}

export interface PnlSection {
  id: 'income' | 'cogs' | 'expenses' | 'other_income' | 'other_expenses';
  title: string;
  rows: PnlAccountRow[];
}

export const PNL_SECTIONS: PnlSection[] = [
  {
    id: 'income',
    title: 'Income',
    rows: [
      {
        account: 'Rental income',
        current: 0,
        previous: 0,
        children: [
          { account: 'Tent and structure rentals', current: 2_184_000, previous: 1_905_500 },
          { account: 'Furniture rentals', current: 1_146_240, previous: 1_020_300 },
          { account: 'Lighting and AV rentals', current: 612_500, previous: 588_000 },
        ],
      },
      { account: 'Services', current: 842_900, previous: 721_450 },
      { account: 'Delivery fees', current: 133_000, previous: 118_500 },
      { account: 'Discounts given', current: -42_500, previous: -31_000 },
    ],
  },
  {
    id: 'cogs',
    title: 'Cost of Goods Sold',
    rows: [
      { account: 'Cost of goods sold', current: 684_220, previous: 640_100 },
      { account: 'Subcontracted labor', current: 420_000, previous: 388_000 },
    ],
  },
  {
    id: 'expenses',
    title: 'Expenses',
    rows: [
      { account: 'Advertising & marketing', current: 184_065, previous: 150_200 },
      { account: 'Bank charges & fees', current: 4_870, previous: 4_510 },
      { account: 'Equipment rental', current: 418_300, previous: 402_000 },
      { account: 'Insurance', current: 48_900, previous: 48_900 },
      {
        account: 'Payroll expenses',
        current: 0,
        previous: 0,
        children: [
          { account: 'Wages', current: 760_000, previous: 720_000 },
          { account: 'Payroll taxes', current: 102_500, previous: 97_200 },
        ],
      },
      { account: 'Repairs & maintenance', current: 61_980, previous: 88_400 },
      { account: 'Software & apps', current: 24_000, previous: 21_000 },
      { account: 'Utilities', current: 31_455, previous: 29_870 },
      {
        account: 'Vehicle expenses',
        current: 0,
        previous: 0,
        children: [
          { account: 'Fuel', current: 168_640, previous: 151_220 },
          { account: 'Vehicle repairs', current: 127_500, previous: 64_000 },
        ],
      },
    ],
  },
  {
    id: 'other_income',
    title: 'Other Income',
    rows: [{ account: 'Interest earned', current: 6_215, previous: 5_980 }],
  },
  {
    id: 'other_expenses',
    title: 'Other Expenses',
    rows: [{ account: 'Depreciation', current: 95_000, previous: 95_000 }],
  },
];
