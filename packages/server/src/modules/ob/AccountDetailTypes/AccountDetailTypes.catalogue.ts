/**
 * Evenbooks account detail types: a QuickBooks-style sub-classification of the engine's account types.
 *
 * Detail-type names follow the public QuickBooks accounting API's US AccountSubType values (UI-style spacing).
 * The list is UNVERIFIED against the current QuickBooks UI and is not published in full by Intuit.
 * Keys and descriptions are Evenbooks' own. Detail types never change postings or report sections.
 * See docs/evenbooks/design/a3-account-detail-types.md.
 */

export interface AccountDetailTypeGroup {
  key: string;
  label: string;
  /** Engine `account_type` keys that belong to this group. */
  accountTypes: string[];
}

export interface AccountDetailType {
  key: string;
  label: string;
  group: string;
  description: string;
  /** Engine `account_type` keys this detail type may be used with. */
  accountTypes: string[];
}

export const ACCOUNT_DETAIL_TYPE_GROUPS: AccountDetailTypeGroup[] = [
  { key: 'bank', label: 'Bank', accountTypes: ['cash', 'bank'] },
  {
    key: 'accounts_receivable',
    label: 'Accounts receivable (A/R)',
    accountTypes: ['accounts-receivable'],
  },
  {
    key: 'other_current_assets',
    label: 'Other Current Assets',
    accountTypes: ['inventory', 'other-current-asset'],
  },
  { key: 'fixed_assets', label: 'Fixed Assets', accountTypes: ['fixed-asset'] },
  {
    key: 'other_assets',
    label: 'Other Assets',
    accountTypes: ['non-current-asset'],
  },
  {
    key: 'accounts_payable',
    label: 'Accounts payable (A/P)',
    accountTypes: ['accounts-payable'],
  },
  { key: 'credit_card', label: 'Credit Card', accountTypes: ['credit-card'] },
  {
    key: 'other_current_liabilities',
    label: 'Other Current Liabilities',
    accountTypes: ['tax-payable', 'other-current-liability'],
  },
  {
    key: 'long_term_liabilities',
    label: 'Long Term Liabilities',
    accountTypes: ['long-term-liability', 'non-current-liability'],
  },
  { key: 'equity', label: 'Equity', accountTypes: ['equity'] },
  { key: 'income', label: 'Income', accountTypes: ['income'] },
  {
    key: 'other_income',
    label: 'Other Income',
    accountTypes: ['other-income'],
  },
  {
    key: 'cost_of_goods_sold',
    label: 'Cost of Goods Sold',
    accountTypes: ['cost-of-goods-sold'],
  },
  { key: 'expenses', label: 'Expenses', accountTypes: ['expense'] },
  {
    key: 'other_expense',
    label: 'Other Expense',
    accountTypes: ['other-expense'],
  },
];

/** [key, label, description, extra engine account types beyond the group's own]. */
type Row = [string, string, string, string[]?];

const ROWS: Record<string, Row[]> = {
  bank: [
    [
      'cash_on_hand',
      'Cash on hand',
      'Physical cash kept at the business, such as a till or petty cash.',
    ],
    [
      'checking',
      'Checking',
      'An everyday bank account used for deposits and payments.',
    ],
    [
      'money_market',
      'Money market',
      'A money market account held at a bank or broker.',
    ],
    [
      'rents_held_in_trust',
      'Rents held in trust',
      "Tenants' rent or deposits held on their behalf.",
    ],
    ['savings', 'Savings', 'An interest-bearing savings account.'],
    ['trust_account', 'Trust account', 'Money held in trust for clients.'],
  ],
  accounts_receivable: [
    [
      'accounts_receivable',
      'Accounts receivable (A/R)',
      'Amounts customers owe for invoiced sales.',
    ],
  ],
  other_current_assets: [
    [
      'allowance_for_bad_debts',
      'Allowance for bad debts',
      'Estimated receivables that will not be collected.',
    ],
    [
      'development_costs',
      'Development costs',
      'Costs of developing a product or project, held until used.',
    ],
    [
      'employee_cash_advances',
      'Employee cash advances',
      'Cash advanced to employees and due back.',
    ],
    ['inventory', 'Inventory', 'Cost of goods held for sale.'],
    [
      'investment_mortgage_real_estate_loans',
      'Investment – Mortgage/real estate loans',
      'Short-term loans secured by real estate.',
    ],
    [
      'investment_tax_exempt_securities',
      'Investment – Tax-exempt securities',
      'Short-term securities whose income is tax-exempt.',
    ],
    [
      'investment_us_government_obligations',
      'Investment – U.S. government obligations',
      'Short-term government bonds and bills.',
    ],
    [
      'investments_other',
      'Investments – Other',
      'Other short-term investments.',
    ],
    [
      'loans_to_officers',
      'Loans to officers',
      'Short-term loans made to company officers.',
    ],
    [
      'loans_to_others',
      'Loans to others',
      'Short-term loans made to other parties.',
    ],
    [
      'loans_to_stockholders',
      'Loans to stockholders',
      'Short-term loans made to owners or shareholders.',
    ],
    [
      'other_current_assets',
      'Other current assets',
      'Assets expected to be used or converted to cash within a year.',
    ],
    [
      'prepaid_expenses',
      'Prepaid expenses',
      'Payments made in advance for goods or services not yet received.',
    ],
    [
      'retainage',
      'Retainage',
      'Amounts customers hold back until a project is finished.',
    ],
    [
      'undeposited_funds',
      'Undeposited funds',
      'Payments received but not yet deposited to a bank account.',
      ['cash'],
    ],
  ],
  fixed_assets: [
    [
      'accumulated_amortization',
      'Accumulated amortization',
      'Total amortization taken on intangible fixed assets.',
    ],
    [
      'accumulated_depletion',
      'Accumulated depletion',
      'Total depletion taken on natural resources.',
    ],
    [
      'accumulated_depreciation',
      'Accumulated depreciation',
      'Total depreciation taken on fixed assets.',
    ],
    ['buildings', 'Buildings', 'Buildings the business owns.'],
    [
      'depletable_assets',
      'Depletable assets',
      'Natural resources such as timber or minerals.',
    ],
    [
      'furniture_and_fixtures',
      'Furniture & fixtures',
      'Furniture and fittings the business owns.',
    ],
    [
      'intangible_assets',
      'Intangible assets',
      'Non-physical assets such as patents or trademarks.',
    ],
    ['land', 'Land', 'Land the business owns.'],
    [
      'leasehold_improvements',
      'Leasehold improvements',
      'Improvements made to leased property.',
    ],
    [
      'machinery_and_equipment',
      'Machinery & equipment',
      'Machines, computers and other equipment.',
    ],
    [
      'other_fixed_assets',
      'Other fixed assets',
      'Long-lived physical assets not listed elsewhere.',
    ],
    ['vehicles', 'Vehicles', 'Vehicles the business owns.'],
  ],
  other_assets: [
    [
      'accumulated_amortization_of_other_assets',
      'Accumulated amortization of other assets',
      'Total amortization taken on other long-term assets.',
    ],
    [
      'goodwill',
      'Goodwill',
      'Price paid for a business above the value of its net assets.',
    ],
    [
      'lease_buyout',
      'Lease buyout',
      'Amounts paid to end or take over a lease.',
    ],
    ['licenses', 'Licenses', 'Long-term licences the business has paid for.'],
    [
      'organizational_costs',
      'Organizational costs',
      'Costs of forming the business.',
    ],
    [
      'other_long_term_assets',
      'Other long-term assets',
      'Long-term assets not listed elsewhere.',
    ],
    [
      'security_deposits',
      'Security deposits',
      'Deposits paid that will be returned later.',
    ],
  ],
  accounts_payable: [
    [
      'accounts_payable',
      'Accounts payable (A/P)',
      'Amounts owed to vendors for bills.',
    ],
  ],
  credit_card: [
    ['credit_card', 'Credit card', 'Balances owed on business credit cards.'],
  ],
  other_current_liabilities: [
    [
      'federal_income_tax_payable',
      'Federal income tax payable',
      'Federal income tax owed and not yet paid.',
    ],
    ['insurance_payable', 'Insurance payable', 'Insurance premiums owed.'],
    [
      'line_of_credit',
      'Line of credit',
      'Amounts drawn on a revolving line of credit.',
    ],
    ['loan_payable', 'Loan payable', 'Loans due within a year.'],
    [
      'other_current_liabilities',
      'Other current liabilities',
      'Amounts due within a year not listed elsewhere.',
    ],
    [
      'payroll_clearing',
      'Payroll clearing',
      'Temporary account for payroll amounts in transit.',
    ],
    [
      'payroll_tax_payable',
      'Payroll tax payable',
      'Payroll taxes withheld or owed.',
    ],
    [
      'prepaid_expenses_payable',
      'Prepaid expenses payable',
      'Amounts owed for prepaid goods or services.',
    ],
    [
      'rents_in_trust_liability',
      'Rents in trust – liability',
      'Obligation to return rent or deposits held in trust.',
    ],
    [
      'sales_tax_payable',
      'Sales tax payable',
      'Sales tax collected and owed to a tax agency.',
    ],
    [
      'state_local_income_tax_payable',
      'State/local income tax payable',
      'State or local income tax owed.',
    ],
    [
      'trust_accounts_liabilities',
      'Trust accounts – liabilities',
      'Obligation to return money held in trust.',
    ],
    [
      'undistributed_tips',
      'Undistributed tips',
      'Tips collected and not yet paid to staff.',
    ],
  ],
  long_term_liabilities: [
    ['notes_payable', 'Notes payable', 'Loans due after more than a year.'],
    [
      'other_long_term_liabilities',
      'Other long term liabilities',
      'Long-term obligations not listed elsewhere.',
    ],
    [
      'shareholder_notes_payable',
      'Shareholder notes payable',
      'Long-term loans from owners or shareholders.',
    ],
  ],
  equity: [
    [
      'accumulated_adjustment',
      'Accumulated adjustment',
      'Accumulated adjustments to equity for some corporations.',
    ],
    ['common_stock', 'Common stock', 'Value of common shares issued.'],
    [
      'estimated_taxes',
      'Estimated taxes',
      "Owner's estimated tax payments made from the business.",
    ],
    [
      'health_insurance_premium',
      'Health insurance premium',
      "Owner's health insurance paid by the business.",
    ],
    [
      'opening_balance_equity',
      'Opening balance equity',
      'Offset for opening balances entered at setup.',
    ],
    [
      'owners_equity',
      "Owner's equity",
      "Owner's investment in and draws from the business.",
    ],
    [
      'paid_in_capital_or_surplus',
      'Paid-in capital or surplus',
      'Amounts paid for shares above their par value.',
    ],
    [
      'partner_contributions',
      'Partner contributions',
      'Amounts partners put into the business.',
    ],
    [
      'partner_distributions',
      'Partner distributions',
      'Amounts paid out to partners.',
    ],
    ['partners_equity', "Partner's equity", "Partners' share of the business."],
    [
      'personal_expense',
      'Personal expense',
      'Personal spending paid by the business.',
    ],
    [
      'personal_income',
      'Personal income',
      'Personal income deposited to the business.',
    ],
    ['preferred_stock', 'Preferred stock', 'Value of preferred shares issued.'],
    [
      'retained_earnings',
      'Retained earnings',
      'Accumulated profits kept in the business.',
    ],
    [
      'treasury_stock',
      'Treasury stock',
      'Shares the business has bought back.',
    ],
  ],
  income: [
    [
      'discounts_refunds_given',
      'Discounts/refunds given',
      'Discounts and refunds given to customers.',
    ],
    [
      'non_profit_income',
      'Non-profit income',
      'Income of a non-profit organisation.',
    ],
    [
      'other_primary_income',
      'Other primary income',
      'Main business income not listed elsewhere.',
    ],
    [
      'sales_of_product_income',
      'Sales of product income',
      'Income from selling products.',
    ],
    [
      'service_fee_income',
      'Service/fee income',
      'Income from services or fees.',
    ],
    [
      'unapplied_cash_payment_income',
      'Unapplied cash payment income',
      'Cash received from customers not applied to invoices.',
    ],
  ],
  other_income: [
    [
      'dividend_income',
      'Dividend income',
      'Dividends received on investments.',
    ],
    [
      'interest_earned',
      'Interest earned',
      'Interest received on deposits or loans.',
    ],
    [
      'other_investment_income',
      'Other investment income',
      'Investment income not listed elsewhere.',
    ],
    [
      'other_miscellaneous_income',
      'Other miscellaneous income',
      'Income outside normal operations.',
    ],
    [
      'tax_exempt_interest',
      'Tax-exempt interest',
      'Interest that is not taxable.',
    ],
  ],
  cost_of_goods_sold: [
    [
      'cost_of_labor_cos',
      'Cost of labor – COS',
      'Labour directly used to deliver goods or services sold.',
    ],
    [
      'equipment_rental_cos',
      'Equipment rental – COS',
      'Equipment rented to deliver goods or services sold.',
    ],
    [
      'other_costs_of_services_cos',
      'Other costs of services – COS',
      'Other direct costs of services sold.',
    ],
    [
      'shipping_freight_delivery_cos',
      'Shipping, freight & delivery – COS',
      'Shipping costs for goods sold.',
    ],
    [
      'supplies_materials_cogs',
      'Supplies & materials – COGS',
      'Cost of goods and materials sold.',
    ],
  ],
  expenses: [
    [
      'advertising_promotional',
      'Advertising/promotional',
      'Advertising and promotion costs.',
    ],
    ['auto', 'Auto', 'Vehicle running costs for the business.'],
    ['bad_debts', 'Bad debts', 'Receivables written off as uncollectable.'],
    ['bank_charges', 'Bank charges', 'Bank and card processing fees.'],
    [
      'charitable_contributions',
      'Charitable contributions',
      'Donations to charities.',
    ],
    [
      'commissions_and_fees',
      'Commissions & fees',
      'Commissions and fees paid to others.',
    ],
    [
      'cost_of_labor',
      'Cost of labor',
      'Labour costs not part of cost of sales.',
    ],
    [
      'dues_and_subscriptions',
      'Dues & subscriptions',
      'Memberships and subscriptions.',
    ],
    ['entertainment', 'Entertainment', 'Business entertainment costs.'],
    [
      'entertainment_meals',
      'Entertainment meals',
      'Meals as part of business entertainment.',
    ],
    ['equipment_rental', 'Equipment rental', 'Rented equipment.'],
    [
      'finance_costs',
      'Finance costs',
      'Costs of borrowing other than interest.',
    ],
    ['insurance', 'Insurance', 'Business insurance premiums.'],
    ['interest_paid', 'Interest paid', 'Interest on loans and credit.'],
    [
      'legal_and_professional_fees',
      'Legal & professional fees',
      'Lawyers, accountants and consultants.',
    ],
    [
      'office_general_administrative_expenses',
      'Office/general administrative expenses',
      'Office and general running costs.',
    ],
    [
      'other_business_expenses',
      'Other business expenses',
      'Business expenses not listed elsewhere.',
    ],
    [
      'other_miscellaneous_service_cost',
      'Other miscellaneous service cost',
      'Miscellaneous service costs.',
    ],
    [
      'payroll_expenses',
      'Payroll expenses',
      'Wages, salaries and employer payroll costs.',
    ],
    [
      'promotional_meals',
      'Promotional meals',
      'Meals provided to promote the business.',
    ],
    [
      'rent_or_lease_of_buildings',
      'Rent or lease of buildings',
      'Rent for premises.',
    ],
    ['repair_and_maintenance', 'Repair & maintenance', 'Repairs and upkeep.'],
    [
      'shipping_freight_delivery',
      'Shipping, freight & delivery',
      'Shipping costs not part of cost of sales.',
    ],
    [
      'supplies_and_materials',
      'Supplies & materials',
      'Supplies used in running the business.',
    ],
    ['taxes_paid', 'Taxes paid', 'Business taxes and licences.'],
    ['travel', 'Travel', 'Business travel.'],
    ['travel_meals', 'Travel meals', 'Meals while travelling for business.'],
    [
      'unapplied_cash_bill_payment_expense',
      'Unapplied cash bill payment expense',
      'Payments to vendors not applied to bills.',
    ],
    ['utilities', 'Utilities', 'Electricity, water, phone and internet.'],
  ],
  other_expense: [
    ['amortization', 'Amortization', 'Amortization of intangible assets.'],
    [
      'depreciation',
      'Depreciation',
      'Depreciation of fixed assets.',
      ['expense'],
    ],
    [
      'exchange_gain_or_loss',
      'Exchange gain or loss',
      'Gains and losses from currency exchange.',
    ],
    ['gas_and_fuel', 'Gas and fuel', 'Fuel for vehicles or equipment.'],
    ['home_office', 'Home office', 'Business use of a home office.'],
    [
      'homeowner_rental_insurance',
      'Homeowner rental insurance',
      'Insurance on a home used for business.',
    ],
    ['mortgage_interest', 'Mortgage interest', 'Interest on a mortgage.'],
    [
      'other_home_office_expenses',
      'Other home office expenses',
      'Other home office costs.',
    ],
    [
      'other_miscellaneous_expense',
      'Other miscellaneous expense',
      'Expenses outside normal operations.',
    ],
    [
      'other_vehicle_expenses',
      'Other vehicle expenses',
      'Vehicle costs not listed elsewhere.',
    ],
    ['parking_and_tolls', 'Parking and tolls', 'Parking fees and road tolls.'],
    [
      'penalties_and_settlements',
      'Penalties & settlements',
      'Fines, penalties and legal settlements.',
    ],
    [
      'rent_and_lease',
      'Rent and lease',
      'Rent and leases outside normal operations.',
    ],
    [
      'repairs_and_maintenance_other',
      'Repairs and maintenance',
      'Repairs outside normal operations.',
    ],
    ['utilities_other', 'Utilities', 'Utilities outside normal operations.'],
    ['vehicle', 'Vehicle', 'General vehicle costs.'],
    ['vehicle_insurance', 'Vehicle insurance', 'Vehicle insurance premiums.'],
    ['vehicle_lease', 'Vehicle lease', 'Vehicle lease payments.'],
    ['vehicle_loan', 'Vehicle loan', 'Vehicle loan payments.'],
    [
      'vehicle_loan_interest',
      'Vehicle loan interest',
      'Interest on vehicle loans.',
    ],
    [
      'vehicle_registration',
      'Vehicle registration',
      'Vehicle registration and licence fees.',
    ],
    ['vehicle_repairs', 'Vehicle repairs', 'Vehicle repairs and servicing.'],
    [
      'wash_and_road_services',
      'Wash and road services',
      'Vehicle washing and roadside services.',
    ],
  ],
};

export const ACCOUNT_DETAIL_TYPES: AccountDetailType[] =
  ACCOUNT_DETAIL_TYPE_GROUPS.flatMap((group) =>
    (ROWS[group.key] || []).map(([key, label, description, extra]) => ({
      key,
      label,
      group: group.key,
      description,
      accountTypes: [...group.accountTypes, ...(extra || [])],
    })),
  );

const BY_KEY = new Map(ACCOUNT_DETAIL_TYPES.map((d) => [d.key, d]));

/** Default detail type for each engine account type. */
export const DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE: Record<string, string> = {
  cash: 'cash_on_hand',
  bank: 'checking',
  'accounts-receivable': 'accounts_receivable',
  inventory: 'inventory',
  'other-current-asset': 'other_current_assets',
  'fixed-asset': 'other_fixed_assets',
  'non-current-asset': 'other_long_term_assets',
  'accounts-payable': 'accounts_payable',
  'credit-card': 'credit_card',
  'tax-payable': 'sales_tax_payable',
  'other-current-liability': 'other_current_liabilities',
  'long-term-liability': 'other_long_term_liabilities',
  'non-current-liability': 'other_long_term_liabilities',
  equity: 'owners_equity',
  income: 'other_primary_income',
  'other-income': 'other_miscellaneous_income',
  'cost-of-goods-sold': 'supplies_materials_cogs',
  expense: 'other_business_expenses',
  'other-expense': 'other_miscellaneous_expense',
};

/** Detail types for the engine's predefined (seeded) accounts, by slug. */
export const DEFAULT_DETAIL_TYPE_BY_SLUG: Record<string, string> = {
  'bank-account': 'checking',
  'saving-bank-account': 'savings',
  'undeposited-funds': 'undeposited_funds',
  'petty-cash': 'cash_on_hand',
  'computer-equipment': 'machinery_and_equipment',
  'office-equipment': 'machinery_and_equipment',
  'accounts-receivable': 'accounts_receivable',
  'inventory-asset': 'inventory',
  'prepaid-expenses': 'prepaid_expenses',
  'accounts-payable': 'accounts_payable',
  'tax-payable': 'sales_tax_payable',
  'retained-earnings': 'retained_earnings',
  'opening-balance-equity': 'opening_balance_equity',
  'owner-equity': 'owners_equity',
  drawings: 'partner_distributions',
  'cost-of-goods-sold': 'supplies_materials_cogs',
  'office-expenses': 'office_general_administrative_expenses',
  rent: 'rent_or_lease_of_buildings',
  'exchange-grain-loss': 'exchange_gain_or_loss',
  'bank-fees-and-charges': 'bank_charges',
  'depreciation-expense': 'depreciation',
  'sales-of-product-income': 'sales_of_product_income',
  'sales-of-service-income': 'service_fee_income',
};

export function getAccountDetailType(key: string): AccountDetailType | null {
  return BY_KEY.get(key) || null;
}

export function getDetailTypesForAccountType(
  accountType: string,
): AccountDetailType[] {
  return ACCOUNT_DETAIL_TYPES.filter((d) =>
    d.accountTypes.includes(accountType),
  );
}

export function isDetailTypeAllowed(
  detailType: string,
  accountType: string,
): boolean {
  return Boolean(BY_KEY.get(detailType)?.accountTypes.includes(accountType));
}

/**
 * Default detail type for an account: the slug override when it fits the account type, otherwise the
 * account type's default. Returns null for an unknown account type.
 */
export function resolveDefaultDetailType(
  accountType: string,
  slug?: string | null,
): string | null {
  const bySlug = slug ? DEFAULT_DETAIL_TYPE_BY_SLUG[slug] : undefined;
  if (bySlug && isDetailTypeAllowed(bySlug, accountType)) return bySlug;
  return DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE[accountType] || null;
}
