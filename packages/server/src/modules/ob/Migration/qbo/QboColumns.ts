/**
 * Evenbooks M1: QuickBooks Online export column names per resource.
 * Aliases are compared after normaliseHeader (lower-case, letters and digits only); the first match wins.
 */

export const QBO_RESOURCES = [
  'accounts',
  'customers',
  'vendors',
  'items',
  'invoices',
  'bills',
] as const;

export type QboResource = (typeof QBO_RESOURCES)[number];

export const isQboResource = (value: unknown): value is QboResource =>
  (QBO_RESOURCES as readonly unknown[]).includes(value);

export interface QboColumnSpec {
  /** canonical field -> header aliases (already in display form; normalised when matched). */
  fields: Record<string, string[]>;
  required: string[];
  /** Field that a grouped report puts on its own header row (open invoices / unpaid bills). */
  groupField?: string;
  /** Evenbooks G38: line-content columns; a "Total ..." value in one of them is data, not a total row. */
  contentFields?: string[];
}

const contactFields = (nameAliases: string[]) => ({
  name: nameAliases,
  company: ['Company', 'Company name'],
  firstName: ['First name'],
  lastName: ['Last name'],
  email: ['Email', 'Email address'],
  phone: ['Phone', 'Phone numbers', 'Phone number', 'Work phone'],
  mobile: ['Mobile', 'Mobile phone'],
  website: ['Website'],
  street: ['Billing address', 'Street', 'Billing street', 'Address'],
  city: ['City', 'Billing city'],
  state: ['State', 'Billing state', 'Province'],
  zip: ['ZIP', 'Zip code', 'Postal code', 'Billing ZIP'],
  country: ['Country', 'Billing country'],
  terms: ['Terms'],
  notes: ['Notes', 'Note'],
  currency: ['Currency'],
  openingBalance: ['Opening balance', 'Open balance', 'Balance'],
});

export const QBO_COLUMNS: Record<QboResource, QboColumnSpec> = {
  accounts: {
    fields: {
      name: ['Account', 'Full name', 'Account name', 'Name'],
      type: ['Type', 'Account type'],
      detailType: ['Detail type'],
      description: ['Description'],
      code: ['Account #', 'Account number', 'Number', 'Code'],
    },
    required: ['name', 'type'],
  },
  customers: {
    fields: contactFields([
      'Customer',
      'Customer full name',
      'Display name',
      'Name',
      'Customer name',
    ]),
    required: ['name'],
  },
  vendors: {
    fields: contactFields(['Vendor', 'Display name', 'Name', 'Vendor name']),
    required: ['name'],
  },
  items: {
    fields: {
      name: ['Product/Service name', 'Product/Service', 'Name', 'Item name'],
      type: ['Type', 'Item type'],
      sku: ['SKU'],
      salesDescription: ['Sales description', 'Description'],
      price: ['Sales price / rate', 'Sales price', 'Price', 'Rate'],
      incomeAccount: ['Income account'],
      purchaseDescription: ['Purchase description'],
      cost: ['Purchase cost', 'Cost'],
      expenseAccount: ['Expense account'],
      inventoryAccount: ['Inventory asset account'],
      qtyOnHand: ['Quantity on hand', 'Qty on hand'],
    },
    required: ['name'],
  },
  invoices: {
    fields: {
      date: ['Date', 'Invoice date'],
      txnType: ['Transaction type', 'Type'],
      num: ['Num', 'No.', 'Invoice no', 'Invoice number', 'Number'],
      customer: ['Customer', 'Name', 'Customer full name'],
      dueDate: ['Due date'],
      terms: ['Terms'],
      memo: ['Memo/Description', 'Memo', 'Description'],
      amount: ['Amount', 'Total'],
      openBalance: ['Open balance', 'Balance'],
    },
    required: ['date', 'customer', 'openBalance'],
    groupField: 'customer',
  },
  bills: {
    fields: {
      date: ['Date', 'Bill date'],
      txnType: ['Transaction type', 'Type'],
      num: ['Num', 'No.', 'Bill no', 'Bill number', 'Number'],
      vendor: ['Vendor', 'Name'],
      dueDate: ['Due date'],
      memo: ['Memo/Description', 'Memo', 'Description'],
      amount: ['Amount', 'Total'],
      openBalance: ['Open balance', 'Balance'],
    },
    required: ['date', 'vendor', 'openBalance'],
    groupField: 'vendor',
  },
};
