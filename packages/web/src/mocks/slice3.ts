/**
 * MOCK DATA LAYER for products and services, journal entries and settings (demo sessions). In memory; resets on
 * reload. Spread into `mockSource` in `./api.ts`. Names are invented.
 */
import type { DataSource } from '@/data/source';
import type { CompanySettings, DimensionSettings, Item, JournalDetail, Preferences } from '@/data/types';
import { nextNumberFrom } from '@/data/engine/journals';
import { addDays, todayIso } from '@/lib/dates';

const latency = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const item = (id: string, name: string, extra: Partial<Item>): Item => ({
  id,
  name,
  sku: '',
  type: 'service',
  active: true,
  sellable: true,
  salesDescription: '',
  salesPrice: null,
  incomeAccountId: 'inc1',
  salesTaxRateId: null,
  purchasable: false,
  purchaseDescription: '',
  cost: null,
  expenseAccountId: null,
  inventoryAccountId: null,
  qtyOnHand: null,
  reorderPoint: null,
  ...extra,
});

const ITEMS: Item[] = [
  item('i1', 'Tent rental 20x30', {
    sku: 'TNT-2030',
    salesDescription: 'Frame tent 20 ft x 30 ft, one day, installed',
    salesPrice: 85_000,
  }),
  item('i2', 'Event setup labor', {
    sku: 'LAB-SET',
    salesDescription: 'Setup crew, per hour',
    salesPrice: 6_500,
  }),
  item('i3', 'Table linen, white', {
    type: 'non-inventory',
    sku: 'LIN-WHT',
    salesDescription: 'Round table linen, 120 in',
    salesPrice: 1_800,
    purchasable: true,
    cost: 700,
    expenseAccountId: 'exp5',
  }),
  item('i4', 'Folding chair', {
    type: 'inventory',
    sku: 'CHR-FLD',
    salesDescription: 'White folding chair',
    salesPrice: 4_500,
    purchasable: true,
    cost: 2_200,
    expenseAccountId: 'exp5',
    inventoryAccountId: 'inv1',
    qtyOnHand: 240,
    reorderPoint: 50,
  }),
];

const COMPANY: CompanySettings = {
  name: 'Lakeside Event Rentals',
  industry: 'Event rentals',
  taxNumber: '',
  location: 'US',
  baseCurrency: 'USD',
  fiscalYear: 'january',
  dateFormat: 'MM/DD/yyyy',
  timezone: 'America/Chicago',
  address: {
    address1: '120 Harbor Rd',
    address2: '',
    city: 'Springfield',
    stateProvince: 'IL',
    postalCode: '62701',
    phone: '555-0142',
  },
};

const PREFERENCES: Preferences = {
  accountingBasis: 'accrual',
  invoiceAutoNumber: true,
  invoicePrefix: '',
  invoiceNextNumber: '1043',
  invoiceMessage: 'Thank you for your business.',
  invoiceTermsAndConditions: '',
  // Sample data numbers these forms itself (mocks/sales-forms.ts), so they start as custom numbers (blank forms).
  estimateAutoNumber: false,
  estimatePrefix: 'EST-',
  estimateNextNumber: '00001',
  estimateMessage: '',
  estimateTermsAndConditions: '',
  receiptAutoNumber: false,
  receiptPrefix: 'REC-',
  receiptNextNumber: '00001',
  receiptMessage: '',
  receiptTermsAndConditions: '',
  creditMemoAutoNumber: false,
  creditMemoPrefix: 'CN-',
  creditMemoNextNumber: '00001',
  creditMemoMessage: '',
  creditMemoTermsAndConditions: '',
  expensePaymentAccountId: null,
  billPaymentAccountId: null,
  accountNumbersRequired: false,
  accountNumbersUnique: true,
  itemIncomeAccountId: null,
  itemCostAccountId: null,
  itemInventoryAccountId: null,
};

let items: Item[] = structuredClone(ITEMS);
/** A two-line sample entry, dated `daysAgo` days before today. */
const sampleJournal = (
  n: number,
  daysAgo: number,
  memo: string,
  amount: number,
  [debitAccount, creditAccount]: [string, string],
): JournalDetail => ({
  id: `je${n}`,
  journalNo: String(n),
  date: addDays(todayIso(), -daysAgo),
  memo,
  total: amount,
  published: true,
  locationId: null,
  lines: [
    { accountId: debitAccount, debit: amount, credit: 0, description: memo, contactId: null, classId: null },
    { accountId: creditAccount, debit: 0, credit: amount, description: memo, contactId: null, classId: null },
  ],
});

let journals: JournalDetail[] = [
  sampleJournal(1, 45, 'Move cash to savings', 250_000, ['ba2', 'ba1']),
  sampleJournal(2, 20, 'Office supplies paid by card', 18_450, ['exp2', 'cc1']),
  sampleJournal(3, 3, 'Month-end rent correction', 120_000, ['exp1', 'ba1']),
];
let company: CompanySettings = structuredClone(COMPANY);
let preferences: Preferences = structuredClone(PREFERENCES);
/** The current sample settings, read synchronously (sample invoice numbering, G39). */
export const mockPreferences = (): Preferences => preferences;
let dimensionSettings: DimensionSettings = {
  trackClasses: false,
  classPerTransaction: false,
  trackLocations: false,
  locationLabel: 'Location',
};
let seq = 900;

type Slice3Mock = Pick<
  DataSource,
  | 'items'
  | 'saveItem'
  | 'setItemActive'
  | 'journals'
  | 'journal'
  | 'saveJournal'
  | 'nextJournalNumber'
  | 'companySettings'
  | 'saveCompanySettings'
  | 'preferences'
  | 'savePreferences'
  | 'setDefaultTerm'
  | 'dimensionSettings'
  | 'saveDimensionSettings'
>;

const summary = ({ locationId: _l, lines: _x, ...s }: JournalDetail) => s;

export const slice3Mock: Slice3Mock = {
  items: () => latency([...items].sort((a, b) => a.name.localeCompare(b.name))),
  saveItem: (id, input) => {
    const itemId = id ?? `i${++seq}`;
    const existing = items.find((x) => x.id === itemId);
    const next: Item = {
      ...input,
      id: itemId,
      active: existing?.active ?? true,
      qtyOnHand: input.type === 'inventory' ? (existing?.qtyOnHand ?? 0) : null,
    };
    items = existing ? items.map((x) => (x.id === itemId ? next : x)) : [...items, next];
    return latency({ id: itemId });
  },
  setItemActive: (id, active) => {
    items = items.map((x) => (x.id === id ? { ...x, active } : x));
    return latency(undefined);
  },
  journals: () => latency(journals.map(summary).sort((a, b) => b.date.localeCompare(a.date))),
  journal: (id) => {
    const j = journals.find((x) => x.id === id);
    return j ? latency(j) : Promise.reject(new Error('Journal entry not found'));
  },
  saveJournal: (id, input) => {
    const jid = id ?? `je${++seq}`;
    const detail: JournalDetail = {
      id: jid,
      journalNo: input.journalNo.trim(),
      date: input.date,
      memo: input.memo,
      total: input.lines.reduce((s, l) => s + l.debit, 0),
      published: true,
      locationId: input.locationId,
      lines: structuredClone(input.lines),
    };
    journals = id ? journals.map((x) => (x.id === jid ? detail : x)) : [...journals, detail];
    return latency({ id: jid, journalNo: detail.journalNo });
  },
  nextJournalNumber: () => latency(nextNumberFrom(journals.map((j) => j.journalNo))),
  companySettings: () => latency(company),
  saveCompanySettings: (input) => {
    company = { ...company, ...input, address: { ...company.address, ...input.address } };
    return latency(undefined);
  },
  preferences: () => latency(preferences),
  savePreferences: (patch) => {
    preferences = { ...preferences, ...patch };
    return latency(undefined);
  },
  // Sample data uses the built-in terms list, which has no stored company default.
  setDefaultTerm: () => latency(undefined),
  dimensionSettings: () => latency(dimensionSettings),
  saveDimensionSettings: (s) => {
    dimensionSettings = { ...s };
    return latency(undefined);
  },
};
